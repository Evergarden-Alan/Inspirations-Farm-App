"""Read and write schedule endpoints for A1c (isolated WSGI app)."""
import json
from http import HTTPStatus
from urllib.parse import parse_qsl
from farm_core.health import readiness
from farm_core.schedule_commands import Conflict, ValidationError, apply as apply_command, preview as preview_command
from farm_core.schedule_reader import read_day, read_management
from farm_core.store import DB, connect
from farm_core.today import day_of

MAX_BODY = 32768
MAX_RESPONSE = 131072

def _json(status, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode()
    if len(raw) > MAX_RESPONSE:
        status, raw = 503, b'{"error":"unavailable"}'
    return status, raw

def make_schedule_app(root, authorize, read_clock=None, read_day_override=None):
    def app(env, start_response):
        def reply(status, data):
            status, raw = _json(status, data)
            start_response(f'{status} {HTTPStatus(status).phrase}', [
                ('Content-Type', 'application/json; charset=utf-8'),
                ('Cache-Control', 'private, no-store'),
                ('Content-Length', str(len(raw))),
            ])
            return [raw]

        method = env['REQUEST_METHOD']
        path = env['PATH_INFO']
        if path == '/live':
            return reply(200, {'status': 'alive'})
        if method not in ('GET', 'POST'):
            return reply(405, {'error': 'method'})
        try:
            scopes = authorize(env)
        except Exception:
            return reply(503, {'error': 'unavailable'})
        if scopes is None:
            return reply(401, {'error': 'identity'})
        try:
            if path == '/v1/today/extras':
                if method != 'GET':
                    return reply(405, {'error': 'method'})
                if 'today.read' not in scopes:
                    return reply(403, {'error': 'scope'})
                pairs = parse_qsl(env.get('QUERY_STRING', ''), keep_blank_values=True, strict_parsing=True, max_num_fields=1)
                if len(pairs) != 1 or pairs[0][0] != 'date':
                    raise ValueError()
                target = pairs[0][1]
                day_of(target)
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                return reply(200, read_day_override(target) if read_day_override else read_day(root, target))

            if path == '/v1/schedule-rules' and method == 'GET':
                if 'schedule.read' not in scopes:
                    return reply(403, {'error': 'scope'})
                pairs = parse_qsl(env.get('QUERY_STRING', ''), keep_blank_values=True, strict_parsing=True, max_num_fields=1)
                if len(pairs) != 1 or pairs[0][0] != 'date':
                    raise ValueError()
                target = pairs[0][1]
                day_of(target)
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                return reply(200, read_management(root, target))

            if path == '/v1/schedule-rules/preview' and method == 'POST':
                if 'schedule.read' not in scopes:
                    return reply(403, {'error': 'scope'})
                command = _read_body(env)
                if command is None:
                    return reply(413, {'error': 'too_large'})
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                return reply(200, preview_command(root, command, _clock(read_clock)))

            if path == '/v1/schedule-rules' and method == 'POST':
                if 'schedule.write' not in scopes:
                    return reply(403, {'error': 'scope'})
                command = _read_body(env)
                if command is None:
                    return reply(413, {'error': 'too_large'})
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                try:
                    return reply(200, apply_command(root, command, _clock(read_clock)))
                except Conflict as err:
                    return reply(409, {'error': err.code, 'code': err.code})
                except ValidationError as err:
                    return reply(400, {'error': str(err), 'code': str(err)})

            exception_path = None
            if path.startswith('/v1/schedule-rules/') and path.endswith('/exceptions') and method == 'POST':
                rule_id = path[len('/v1/schedule-rules/'):-len('/exceptions')]
                if not rule_id or '/' in rule_id:
                    return reply(404, {'error': 'route'})
                exception_path = rule_id
            if exception_path is not None:
                if 'schedule.write' not in scopes:
                    return reply(403, {'error': 'scope'})
                command = _read_body(env)
                if command is None:
                    return reply(413, {'error': 'too_large'})
                if not isinstance(command, dict) or command.get('ruleId') != exception_path:
                    return reply(400, {'error': 'rule_mismatch', 'code': 'RULE_MISMATCH'})
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                try:
                    return reply(200, apply_command(root, command, _clock(read_clock)))
                except Conflict as err:
                    return reply(409, {'error': err.code, 'code': err.code})
                except ValidationError as err:
                    return reply(400, {'error': str(err), 'code': str(err)})

            if path.startswith('/v1/schedule-operations/') and method == 'GET':
                if 'schedule.read' not in scopes and 'schedule.write' not in scopes:
                    return reply(403, {'error': 'scope'})
                operation_id = path[len('/v1/schedule-operations/'):]
                if not operation_id or '/' in operation_id:
                    return reply(404, {'error': 'route'})
                row = _read_receipt(root, operation_id)
                if row is None:
                    return reply(404, {'state': 'pending_verification', 'operationId': operation_id})
                return reply(200, row)
            return reply(404, {'error': 'route'})
        except ValueError:
            return reply(400, {'error': 'invalid_input'})
        except Exception:
            return reply(503, {'error': 'unavailable'})
    return app

def _clock(read_clock):
    from datetime import datetime, timezone
    return read_clock() if read_clock else datetime.now(timezone.utc)

def _read_body(env):
    try:
        length = int(env.get('CONTENT_LENGTH') or 0)
    except ValueError:
        raise ValueError()
    if length > MAX_BODY:
        return None
    raw = env['wsgi.input'].read(length) if length else b''
    if len(raw) > MAX_BODY:
        return None
    if not raw:
        raise ValueError()
    return json.loads(raw.decode('utf-8'))

def _read_receipt(root, operation_id):
    from contextlib import closing
    with closing(connect(root)) as db:
        row = db.execute('SELECT operation_id, applied_rev, rule_id, action, applied_at_utc FROM schedule_receipt WHERE operation_id=?', (operation_id,)).fetchone()
    if not row:
        return None
    return {'operationId': row[0], 'state': 'committed', 'revision': f's{row[1]}', 'ruleId': row[2], 'action': row[3], 'appliedAtUtc': row[4]}
