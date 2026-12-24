from pathlib import Path
from tempfile import TemporaryDirectory
import json, unittest
from farm_core.store import initialize
from service.today_app import make_app

class Service(unittest.TestCase):
    def test_routes(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            calls=[]
            def read(day):
                calls.append(day)
                return dict(date=day,revision='s0',coverage='complete',slots=[])
            def call(path, scope=None, query='', source=read, method='GET', headers=None, auth=None):
                status=[]
                app=make_app(root,lambda env:scope,source)
                env=dict(REQUEST_METHOD=method,PATH_INFO=path,QUERY_STRING=query)
                if headers: env['HTTP_AUTHORIZATION']=headers.get('Authorization','')
                body=b''.join(app(env,lambda s,h:status.append(int(s.split()[0]))))
                self.assertLessEqual(len(body),131072)
                if auth is not None: auth.append((status[0], body))
                return status[0]
            route='/v1/today/extras'
            arg='date=2026-12-24'
            self.assertEqual(call('/live'),200)
            self.assertEqual(call('/ready',{'maintenance'}),200)
            self.assertEqual(call(route,None,arg),401)
            self.assertEqual(call(route,{'maintenance'},arg),403)
            self.assertEqual(call(route,{'today.read'},arg+'&'+arg),400)
            self.assertEqual(call(route,{'today.read'},arg,None),503)
            self.assertEqual(calls,[])
            self.assertEqual(call(route,{'today.read'},arg),200)
            self.assertEqual(calls,['2026-12-24'])

    def test_methods_routes_and_identity(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            calls=[]
            def read(day):
                calls.append(day)
                return dict(date=day,revision='s0',coverage='complete',slots=[])
            seen=[]
            app=make_app(root,lambda env: ({'today.read'} if env.get('HTTP_AUTHORIZATION')=='Bearer good' else None), read)
            def call(method, path, query='', auth=None):
                env=dict(REQUEST_METHOD=method,PATH_INFO=path,QUERY_STRING=query)
                if auth is not None: env['HTTP_AUTHORIZATION']=auth
                out=[]
                body=b''.join(app(env,lambda s,h:out.append(int(s.split()[0]))))
                return out[0], body
            self.assertEqual(call('POST','/live')[0],405)
            self.assertEqual(call('GET','/unknown')[0],404)
            self.assertEqual(call('GET','/v1/today/extras','date=2026-12-24')[0],401)
            self.assertEqual(call('GET','/v1/today/extras','date=2026-12-24','Bearer bad')[0],401)
            self.assertEqual(call('GET','/v1/today/extras','date=2026-12-24','Bearer good')[0],200)
            self.assertEqual(call('GET','/v1/today/extras','date=2026-12-24&x=1','Bearer good')[0],400)
            self.assertEqual(call('GET','/v1/today/extras','date=','Bearer good')[0],400)
            self.assertEqual(call('GET','/v1/today/extras','date=2026-02-30','Bearer good')[0],400)
            self.assertEqual(calls,['2026-12-24'])

    def test_authorizer_failure_and_oversized_output(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            def boom(env):
                raise RuntimeError('auth backend down')
            app=make_app(root,boom,lambda day: {'date':day,'revision':'s0','coverage':'complete','slots':[]})
            out=[]
            body=b''.join(app(dict(REQUEST_METHOD='GET',PATH_INFO='/v1/today/extras',QUERY_STRING='date=2026-12-24'),lambda s,h:out.append(int(s.split()[0]))))
            self.assertEqual(out[0],503)
            self.assertEqual(json.loads(body),{'error':'unavailable'})

            from unittest.mock import patch
            app2=make_app(root,lambda env:{'today.read'},lambda day: {'date':day,'revision':'s0','coverage':'complete','slots':[]})
            out2=[]
            with patch('service.today_app.MAX_RESPONSE_BYTES', 10):
                body2=b''.join(app2(dict(REQUEST_METHOD='GET',PATH_INFO='/v1/today/extras',QUERY_STRING='date=2026-12-24'),lambda s,h:out2.append(int(s.split()[0]))))
            self.assertEqual(out2[0],503)
            self.assertEqual(json.loads(body2),{'error':'unavailable'})
