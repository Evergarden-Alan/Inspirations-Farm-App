"""Isolated WSGI feed app for B1c (R2 read, W2 write)."""
import json
from http import HTTPStatus
from urllib.parse import parse_qs
from farm_core.health import readiness
from farm_core.unit_of_work import write
from feed.batch import sha, encode
from feed.reader import FeedError, detail, page
from feed.commands import apply_command, canonical

MAX_RESPONSE = 131072
MAX_BODY = 4096


def _json(status, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode()
    if len(raw) > MAX_RESPONSE:
        status, raw = 503, b'{"error":"unavailable"}'
    return status, raw


def _query(env):
    raw = env.get('QUERY_STRING', '')
    if len(raw.encode('utf-8')) > 4096:
        raise FeedError('too_large')
    parsed = parse_qs(raw, keep_blank_values=True, strict_parsing=False)
    filters = {}
    for key, values in parsed.items():
        if len(values) != 1:
            raise FeedError('invalid_input')
        filters[key] = values[0]
    return filters


def _filters(filters):
    out = {}
    if 'view' in filters: out['view'] = filters['view']
    if 'group' in filters: out['group'] = filters['group']
    if 'intent' in filters: out['intent'] = filters['intent']
    if 'sort' in filters: out['sort'] = filters['sort']
    if 'q' in filters: out['q'] = filters['q']
    if 'city' in filters: out['city'] = filters['city']
    if 'unknownCity' in filters:
        if filters['unknownCity'] not in ('0', '1'):
            raise FeedError('invalid_input')
        out['unknownCity'] = filters['unknownCity'] == '1'
    if 'due' in filters: out['due'] = filters['due']
    if 'limit' in filters:
        if not filters['limit'].isdigit() or len(filters['limit']) > 3:
            raise FeedError('invalid_input')
        out['limit'] = int(filters['limit'])
    for key in filters:
        if key not in ('view', 'group', 'intent', 'sort', 'q', 'city', 'unknownCity', 'due', 'limit', 'cursor'):
            raise FeedError('invalid_input')
    return out


def _body(env):
    try:
        length = int(env.get('CONTENT_LENGTH') or 0)
    except ValueError:
        raise FeedError('invalid_input')
    if length > MAX_BODY:
        raise FeedError('too_large')
    raw = env['wsgi.input'].read(length) if length else b''
    if len(raw) > MAX_BODY:
        raise FeedError('too_large')
    if not raw:
        raise FeedError('invalid_input')

    def unique(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError('duplicate')
            obj[key] = value
        return obj

    def invalid(value):
        raise ValueError('nonfinite')

    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=invalid)
    except (UnicodeError, ValueError, RecursionError):
        raise FeedError('invalid_input') from None


def make_feed_app(root, authorize, clock):
    def app(env, start_response):
        def reply(status, data):
            status, raw = _json(status, data)
            start_response(f'{status} {HTTPStatus(status).phrase}', [
                ('Content-Type', 'application/json; charset=utf-8'),
                ('Cache-Control', 'private, no-store'),
                ('Content-Length', str(len(raw))),
            ])
            return [raw]

        method, path = env['REQUEST_METHOD'], env['PATH_INFO']
        if path == '/live':
            return reply(200, {'status': 'alive'})
        try:
            scopes = authorize(env)
        except Exception:
            return reply(503, {'error': 'unavailable'})
        if scopes is None:
            return reply(401, {'error': 'identity'})

        if path == '/v1/feed' and method == 'GET':
            if 'feed.read' not in scopes:
                return reply(403, {'error': 'scope'})
            try:
                q = _query(env)
                cursor = q.pop('cursor', None)
                filters = _filters(q)
                if readiness(root)[0] != 200:
                    return reply(503, {'error': 'unavailable'})
                return reply(200, page(root, filters, clock(), cursor))
            except FeedError as err:
                status = {'invalid_input': 400, 'too_large': 413, 'snapshot_changed': 409,
                          'item_not_found': 404}.get(err.code, 503)
                return reply(status, {'error': err.code, 'code': err.code.upper()})
            except Exception:
                return reply(503, {'error': 'unavailable'})

        if path.startswith('/v1/feed/operations/') and method == 'GET':
            if 'feed.read' not in scopes:
                return reply(403, {'error': 'scope'})
            operation_id = path[len('/v1/feed/operations/'):]
            if not operation_id or '/' in operation_id:
                return reply(404, {'error': 'receipt_unknown', 'code': 'RECEIPT_UNKNOWN'})
            try:
                canonical(1, {
                    'operationId': operation_id, 'baseRevision': 0, 'sourceRevision': 1,
                    'action': 'save', 'value': True,
                })
            except ValueError:
                return reply(400, {'error': 'invalid_input', 'code': 'INVALID_INPUT'})
            from contextlib import closing
            from farm_core.store import connect
            with closing(connect(root)) as db:
                row = db.execute('SELECT result FROM feed_receipt WHERE operation_id=?', (operation_id,)).fetchone()
            if not row:
                return reply(404, {'error': 'receipt_unknown', 'code': 'RECEIPT_UNKNOWN'})
            return reply(200, json.loads(row[0]))

        if path.startswith('/v1/feed/') and path.count('/') == 3 and method == 'GET' and not path.startswith('/v1/feed/operations/'):
            if 'feed.read' not in scopes:
                return reply(403, {'error': 'scope'})
            item_str = path[len('/v1/feed/'):]
            if not item_str.isdigit() or len(item_str) > 19:
                return reply(404, {'error': 'item_not_found', 'code': 'ITEM_NOT_FOUND'})
            try:
                q = _query(env)
                if set(q) - {'snapshot'}:
                    raise FeedError('invalid_input')
                snapshot = q.get('snapshot')
                if snapshot == '':
                    raise FeedError('invalid_input')
                return reply(200, detail(root, int(item_str), clock(), snapshot))
            except FeedError as err:
                status = {'invalid_input': 400, 'too_large': 413, 'snapshot_changed': 409,
                          'item_not_found': 404}.get(err.code, 503)
                return reply(status, {'error': err.code, 'code': err.code.upper()})
            except Exception:
                return reply(503, {'error': 'unavailable'})

        if path.startswith('/v1/feed/') and path.endswith('/state') and method == 'POST':
            return _write(env, reply, root, scopes, path, 'state', clock)
        if path.startswith('/v1/feed/') and path.endswith('/positions') and method == 'POST':
            return _write(env, reply, root, scopes, path, 'positions', clock)

        return reply(404, {'error': 'route'})
    return app


def _write(env, reply, root, scopes, path, kind, clock):
    if 'feed.write' not in scopes:
        return reply(403, {'error': 'scope'})
    middle = path[len('/v1/feed/'):-(len('/' + kind))]
    if not middle.isdigit() or len(middle) > 19:
        return reply(404, {'error': 'item_not_found', 'code': 'ITEM_NOT_FOUND'})
    try:
        body = _body(env)
        if not isinstance(body, dict):
            raise FeedError('invalid_input')
        if kind == 'state' and body.get('action') not in ('save', 'read', 'intent'):
            raise FeedError('invalid_input')
        if kind == 'positions' and body.get('action') != 'position':
            raise FeedError('invalid_input')
        command, digest = canonical(int(middle), body)
    except FeedError as err:
        status = {'invalid_input': 400, 'too_large': 413}.get(err.code, 400)
        return reply(status, {'error': err.code, 'code': err.code.upper()})
    try:
        with write(root) as db:
            result = apply_command(db, command, digest)
        return reply(200, result)
    except ValueError as err:
        status = 409 if str(err) in ('operation_conflict', 'revision_conflict', 'position_exists', 'position_limit') else 404 if str(err) == 'not_found' else 400
        return reply(status, {'error': str(err), 'code': str(err).upper()})
    except Exception:
        return reply(503, {'error': 'unavailable'})
