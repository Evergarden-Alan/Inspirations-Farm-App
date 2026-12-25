"""Isolated WSGI research app for B2/E2 (read-only + personal commands)."""
import json
from http import HTTPStatus
from urllib.parse import parse_qs, unquote

from farm_core.health import readiness
from farm_core.unit_of_work import write
from research.commands import apply, parse_command
from research.reader import ResearchError, detail, objects, page as _page, preferences, receipt

MAX_RESPONSE = 524288
MAX_BODY = 65536
MAX_QUERY = 4096

_READ_PATHS = {'/v1/research', '/v1/research/preferences', '/v1/research/objects'}


def _json(status, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(raw) > MAX_RESPONSE:
        status, raw = 503, b'{"error":"unavailable"}'
    return status, raw


def _query(env):
    raw = env.get('QUERY_STRING', '')
    if len(raw.encode('utf-8')) > MAX_QUERY:
        raise ResearchError('invalid_input')
    try:
        parsed = parse_qs(raw, keep_blank_values=True, strict_parsing=bool(raw), max_num_fields=16)
    except ValueError:
        raise ResearchError('invalid_input') from None
    out = {}
    for key, values in parsed.items():
        if len(values) != 1:
            raise ResearchError('invalid_input')
        out[key] = values[0]
    return out


def _filters(q):
    out = {}
    for key, value in q.items():
        if key not in ('view', 'oid', 'limit', 'cursor'):
            raise ResearchError('invalid_input')
        if key == 'limit':
            if not isinstance(value, str) or not value.isdigit() or len(value) > 3:
                raise ResearchError('invalid_input')
            out['limit'] = int(value)
        else:
            out[key] = value
    return out


def _detail_query(q):
    out = {}
    for key, value in q.items():
        if key not in ('vid', 'iid', 'snapshot'):
            raise ResearchError('invalid_input')
        if not value:
            raise ResearchError('invalid_input')
        out[key] = value
    return out


def _body(env):
    raw_len = env.get('CONTENT_LENGTH')
    if raw_len is None or raw_len == '':
        raise ResearchError('invalid_input')
    try:
        length = int(raw_len)
    except (TypeError, ValueError):
        raise ResearchError('invalid_input') from None
    if length < 0:
        raise ResearchError('invalid_input')
    if length > MAX_BODY:
        raise ResearchError('too_large')
    raw = env['wsgi.input'].read(length) if length else b''
    if len(raw) != length:
        raise ResearchError('invalid_input')
    if not raw:
        raise ResearchError('invalid_input')

    def unique(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError('duplicate')
            obj[key] = value
        return obj

    def invalid(_value):
        raise ValueError('nonfinite')

    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=invalid)
    except (UnicodeError, ValueError, RecursionError):
        raise ResearchError('invalid_input') from None


def _uuid_text(value):
    import re
    return isinstance(value, str) and re.match(
        r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', value) is not None and value == value.lower()


def make_research_app(root, authorize, clock):
    def app(env, start_response):
        def reply(status, data):
            status, raw = _json(status, data)
            start_response(f'{status} {HTTPStatus(status).phrase}', [
                ('Content-Type', 'application/json; charset=utf-8'),
                ('Cache-Control', 'private, no-store'),
                ('Content-Length', str(len(raw))),
            ])
            return [raw]

        def fail(err):
            code = getattr(err, 'code', None) or str(err)
            status = {
                'invalid_input': 400, 'too_large': 413, 'snapshot_changed': 409,
                'not_found': 404, 'receipt_unknown': 404,
                'operation_conflict': 409, 'revision_conflict': 409, 'state_conflict': 409,
            }.get(code, 400)
            return reply(status, {'error': code, 'code': code.upper()})

        method, path = env.get('REQUEST_METHOD'), env.get('PATH_INFO') or ''
        if path == '/live' and method == 'GET':
            return reply(200, {'status': 'alive'})
        try:
            scopes = authorize(env)
        except Exception:
            return reply(503, {'error': 'unavailable'})
        if scopes is None:
            return reply(401, {'error': 'identity'})
        if not isinstance(scopes, (set, frozenset, tuple, list)):
            return reply(503, {'error': 'unavailable'})
        scopes = set(scopes)

        if path == '/v1/research' and method == 'GET':
            if 'research:read' not in scopes:
                return reply(403, {'error': 'scope'})
            try:
                q = _query(env)
                cursor = q.pop('cursor', None)
                filters = _filters(q)
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                return reply(200, _page(root, filters, clock(), cursor))
            except ResearchError as err:
                return fail(err)
            except Exception:
                return reply(503, {'error': 'unavailable'})

        if path.startswith('/v1/research/works/') and method == 'GET':
            if 'research:read' not in scopes:
                return reply(403, {'error': 'scope'})
            wid = path[len('/v1/research/works/'):]
            if not _uuid_text(wid):
                return reply(400, {'error': 'invalid_input', 'code': 'INVALID_INPUT'})
            try:
                q = _detail_query(_query(env))
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                return reply(200, detail(root, wid, vid=q.get('vid'), iid=q.get('iid'),
                                         snapshot=q.get('snapshot'), now=clock()))
            except ResearchError as err:
                return fail(err)
            except Exception:
                return reply(503, {'error': 'unavailable'})

        if path == '/v1/research/preferences' and method == 'GET':
            if 'research:read' not in scopes:
                return reply(403, {'error': 'scope'})
            try:
                if _query(env):
                    raise ResearchError('invalid_input')
                return reply(200, preferences(root))
            except ResearchError as err:
                return fail(err)
            except Exception:
                return reply(503, {'error': 'unavailable'})

        if path == '/v1/research/objects' and method == 'GET':
            if 'research:read' not in scopes:
                return reply(403, {'error': 'scope'})
            try:
                q = _query(env)
                cursor = q.pop('cursor', None)
                if q:
                    raise ResearchError('invalid_input')
                return reply(200, objects(root, cursor))
            except ResearchError as err:
                return fail(err)
            except Exception:
                return reply(503, {'error': 'unavailable'})

        if path.startswith('/v1/research/operations/') and method == 'GET':
            if 'research:read' not in scopes:
                return reply(403, {'error': 'scope'})
            operation_id = path[len('/v1/research/operations/'):]
            if not _uuid_text(operation_id):
                return reply(400, {'error': 'invalid_input', 'code': 'INVALID_INPUT'})
            try:
                if _query(env):
                    raise ResearchError('invalid_input')
                return reply(200, receipt(root, operation_id))
            except ResearchError as err:
                return fail(err)
            except Exception:
                return reply(503, {'error': 'unavailable'})

        if path == '/v1/research/commands' and method == 'POST':
            if 'research:write' not in scopes:
                return reply(403, {'error': 'scope'})
            try:
                if _query(env):
                    raise ResearchError('invalid_input')
                data = _body(env)
                command = parse_command(data)
                with write(root) as db:
                    result = apply(db, command, clock())
                return reply(200, result)
            except ResearchError as err:
                return fail(err)
            except ValueError as err:
                return fail(err)
            except Exception:
                return reply(503, {'error': 'unavailable'})

        return reply(404, {'error': 'route'})
    return app
