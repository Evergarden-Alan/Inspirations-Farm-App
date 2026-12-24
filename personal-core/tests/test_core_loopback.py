from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from http.client import HTTPConnection
from wsgiref.simple_server import make_server, WSGIRequestHandler
import unittest, json, secrets
from farm_core.store import initialize
from service.today_app import make_app

class QuietHandler(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass

class Loopback(unittest.TestCase):
    def test_once(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            token='Bearer '+secrets.token_urlsafe(32)
            def authorize(env):
                return {'today.read'} if env.get('HTTP_AUTHORIZATION')==token else None
            def read(day):
                return dict(date=day,revision='s0',coverage='partial',slots=[])
            app=make_app(root,authorize,read)
            with make_server('127.0.0.1',0,app,handler_class=QuietHandler) as server:
                worker=Thread(target=server.serve_forever,args=(0.02,),daemon=True)
                worker.start()
                try:
                    c=HTTPConnection('127.0.0.1',server.server_port,timeout=2)
                    try:
                        c.request('GET','/v1/today/extras?date=2026-12-24',headers={'Authorization':token})
                        response=c.getresponse()
                        self.assertEqual(response.status,200)
                        self.assertEqual(json.loads(response.read()),read('2026-12-24'))
                        c.request('GET','/v1/today/extras?date=2026-12-24')
                        unauthorized=c.getresponse()
                        self.assertEqual(unauthorized.status,401)
                        unauthorized.read()
                    finally:
                        c.close()
                finally:
                    server.shutdown()
                    worker.join(2)
                self.assertFalse(worker.is_alive())
