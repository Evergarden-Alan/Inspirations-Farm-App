import json
from http import HTTPStatus
from urllib.parse import parse_qsl
from farm_core.health import readiness
from farm_core.today import day_of, validate

MAX_RESPONSE_BYTES = 131072

def make_app(root, authorize, read_day=None):
    def app(env, start_response):
        def reply(code, data):
            raw=json.dumps(data, ensure_ascii=False, separators=(',',':')).encode()
            if len(raw)>MAX_RESPONSE_BYTES:
                code,raw=503,b'{"error":"unavailable"}'
            start_response(str(code)+' '+HTTPStatus(code).phrase,[
                ('Content-Type','application/json; charset=utf-8'),
                ('Cache-Control','private, no-store'),('Content-Length',str(len(raw)))])
            return [raw]
        method,path=env['REQUEST_METHOD'],env['PATH_INFO']
        if method!='GET': return reply(405,{'error':'method'})
        if path=='/live': return reply(200,{'status':'alive'})
        if path not in ('/ready','/v1/today/extras'): return reply(404,{'error':'route'})
        try:
            scopes=authorize(env)
        except Exception:
            return reply(503,{'error':'unavailable'})
        if scopes is None: return reply(401,{'error':'identity'})
        expected='maintenance' if path=='/ready' else 'today.read'
        if expected not in scopes: return reply(403,{'error':'scope'})
        if path=='/ready': return reply(*readiness(root))
        try:
            pairs=parse_qsl(env.get('QUERY_STRING',''),keep_blank_values=True,
                            strict_parsing=True,max_num_fields=1)
            if len(pairs)!=1 or pairs[0][0]!='date': raise ValueError()
            target=pairs[0][1]
            day_of(target)
        except ValueError:
            return reply(400,{'error':'date'})
        if read_day is None or readiness(root)[0]!=200:
            return reply(503,{'error':'unavailable'})
        try:
            payload=validate(target,read_day(target))
            json.dumps(payload,ensure_ascii=False).encode()
        except Exception:
            return reply(503,{'error':'unavailable'})
        return reply(200,payload)
    return app
