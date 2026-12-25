from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4
from wsgiref.simple_server import WSGIRequestHandler, make_server
import json
import unittest

from farm_core.store import initialize
from research.batch import prepare_run
from research.issue import build_issue, publish
from research.repository import ingest
from research.sources import atom, crossref, rss
from service.research_app import make_research_app

FIX = Path(__file__).parent / 'fixtures' / 'research'
AX = atom.parse((FIX / 'arxiv.xml').read_bytes())[0]
CR = crossref.parse((FIX / 'crossref.json').read_bytes())[0]
RSS = rss.parse((FIX / 'mit.xml').read_bytes())[0]
NOW = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)


class Quiet(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass


class LoopbackTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)
        for source, items in (('arxiv', [AX[0], AX[1]]), ('crossref', [CR[0]]), ('mit-news', [RSS[0], RSS[1]])):
            batch = prepare_run(source, 'scope-1',
                                [{'candidates': items, 'failed': False, 'issues': (), 'next_hint': None}],
                                {'from': '2026-12-20', 'to': '2026-12-25'}, str(uuid4()), lambda: NOW)
            ingest(self.root, batch)
        self.issue = build_issue(self.root, NOW, str(uuid4()))
        publish(self.root, self.issue)
        self.card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        self.tokens = {'read': 'tok-read', 'write': 'tok-write'}

    def authorize(self, env):
        auth = env.get('HTTP_AUTHORIZATION')
        if auth == 'Bearer tok-read':
            return {'research:read'}
        if auth == 'Bearer tok-write':
            return {'research:read', 'research:write'}
        return None

    def start(self):
        app = make_research_app(self.root, self.authorize, lambda: NOW)
        server = make_server('127.0.0.1', 0, app, handler_class=Quiet)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        return server, thread

    def stop(self, server, thread):
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)

    def request(self, port, method, path, token=None, body=None):
        headers = {}
        data = None
        if token:
            headers['Authorization'] = f'Bearer {token}'
        if body is not None:
            data = json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'
            headers['Content-Length'] = str(len(data))
        req = Request(f'http://127.0.0.1:{port}{path}', data=data, headers=headers, method=method)
        try:
            with urlopen(req, timeout=5) as response:
                return response.status, dict(response.headers), json.loads(response.read())
        except HTTPError as err:
            try:
                raw = err.read()
                return err.code, dict(err.headers), json.loads(raw) if raw else None
            finally:
                err.close()

    def test_real_http_read_command_conflict_receipt(self):
        server, thread = self.start()
        try:
            port = server.server_port
            status, headers, page = self.request(port, 'GET', '/v1/research?view=brief', 'tok-read')
            self.assertEqual(status, 200)
            self.assertEqual(headers['Cache-Control'], 'private, no-store')
            self.assertIn(self.card['wid'], [i['wid'] for i in page['items']])
            self.assertEqual(self.request(port, 'GET', '/v1/research', None)[0], 401)
            self.assertEqual(self.request(port, 'GET', '/v1/research', 'tok-write') [0], 200)
            status, _, detail = self.request(port, 'GET', f"/v1/research/works/{self.card['wid']}", 'tok-read')
            self.assertEqual(status, 200)
            self.assertEqual(detail['work']['wid'], self.card['wid'])
            # write requires write token
            cmd = {'operationId': '00000000-0000-4000-8000-00000000f001', 'target': f"work:{self.card['wid']}",
                   'expectedRevision': 0, 'action': 'setFlags', 'payload': {'saved': True, 'later': False}}
            self.assertEqual(self.request(port, 'POST', '/v1/research/commands', 'tok-read', cmd)[0], 403)
            status, _, receipt = self.request(port, 'POST', '/v1/research/commands', 'tok-write', cmd)
            self.assertEqual(status, 200)
            self.assertEqual(receipt['revision'], 1)
            # conflicts over HTTP
            stale = dict(cmd, operationId='00000000-0000-4000-8000-00000000f002')
            status, _, err = self.request(port, 'POST', '/v1/research/commands', 'tok-write', stale)
            self.assertEqual(status, 409)
            self.assertEqual(err['code'], 'REVISION_CONFLICT')
            changed = dict(cmd, payload={'saved': False, 'later': True})
            status, _, err = self.request(port, 'POST', '/v1/research/commands', 'tok-write', changed)
            self.assertEqual(status, 409)
            self.assertEqual(err['code'], 'OPERATION_CONFLICT')
            # Receipt lookup with read-only token
            status, _, got = self.request(port, 'GET', f"/v1/research/operations/{cmd['operationId']}", 'tok-read')
            self.assertEqual(status, 200)
            self.assertEqual(got, receipt)
            # Oversize
            status, _, _ = self.request(port, 'POST', '/v1/research/commands', 'tok-write', {'x': 'y' * 70000})
            self.assertEqual(status, 413)
        finally:
            self.stop(server, thread)


if __name__ == '__main__':
    unittest.main()
