from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
import io
import json
import unittest

from farm_core.store import connect, initialize
from research.batch import prepare_run
from research.issue import build_issue, publish
from research.repository import ingest
from research.sources import atom, crossref, rss
from service.research_app import make_research_app

FIX = Path(__file__).parent / 'fixtures' / 'research'
AX = atom.parse((FIX / 'arxiv.xml').read_bytes())[0]
CR = crossref.parse((FIX / 'crossref.json').read_bytes())[0]
RSS = rss.parse((FIX / 'mit.xml').read_bytes())[0]
NOW_DT = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)
NOW = '2026-12-25T04:00:00Z'
OID = '00000000-0000-4000-8000-00000000e001'


class ServiceFixture(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)
        self.seed()

    def seed(self):
        def add(source, items):
            batch = prepare_run(source, 'scope-1',
                                [{'candidates': items, 'failed': False, 'issues': (), 'next_hint': None}],
                                {'from': '2026-12-20', 'to': '2026-12-25'}, str(uuid4()), lambda: NOW_DT)
            ingest(self.root, batch)
        add('arxiv', [AX[0], AX[1]])
        add('crossref', [CR[0]])
        add('mit-news', [RSS[0], RSS[1]])
        self.issue = build_issue(self.root, NOW_DT, str(uuid4()))
        publish(self.root, self.issue)
        self.card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')

    def call(self, method, path, query='', body=None, scopes=('research:read',), *, content_length='auto',
             raw_body=None):
        app = make_research_app(self.root, lambda env: scopes, lambda: NOW_DT)
        env = {'REQUEST_METHOD': method, 'PATH_INFO': path, 'QUERY_STRING': query}
        if body is not None or raw_body is not None:
            raw = raw_body if raw_body is not None else json.dumps(body, ensure_ascii=False).encode('utf-8')
            if content_length == 'auto':
                env['CONTENT_LENGTH'] = str(len(raw))
            elif content_length is not None:
                env['CONTENT_LENGTH'] = content_length
            env['wsgi.input'] = io.BytesIO(raw)
        elif content_length is not None:
            env['CONTENT_LENGTH'] = content_length
        status = []
        headers = []
        out = b''.join(app(env, lambda s, h: (status.append(int(s.split()[0])), headers.extend(h))))
        return status[0], json.loads(out) if out else None, dict(headers)


class ServiceTest(ServiceFixture):
    def test_read_routes_and_scope_isolation(self):
        status, data, headers = self.call('GET', '/v1/research')
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'private, no-store')
        self.assertEqual(len(data['items']), len(self.issue['cards']))
        wid = self.card['wid']
        status, detail, _ = self.call('GET', f'/v1/research/works/{wid}')
        self.assertEqual(status, 200)
        self.assertEqual(detail['work']['wid'], wid)
        status, prefs, _ = self.call('GET', '/v1/research/preferences')
        self.assertEqual(status, 200)
        self.assertEqual(prefs['revision'], 0)
        status, objs, _ = self.call('GET', '/v1/research/objects')
        self.assertEqual(status, 200)
        self.assertEqual(objs['items'], [])
        # Unauthenticated and wrong scope.
        self.assertEqual(self.call('GET', '/v1/research', scopes=None)[0], 401)
        self.assertEqual(self.call('GET', '/v1/research', scopes=('research:write',))[0], 403)
        self.assertEqual(self.call('GET', '/v1/research', scopes=('feed.read',))[0], 403)
        self.assertEqual(self.call('POST', '/v1/research/commands', body={}, scopes=('research:read',))[0], 403)
        # Unknown route / wrong method.
        self.assertEqual(self.call('GET', '/v1/research/nope')[0], 404)
        self.assertEqual(self.call('POST', '/v1/research', body={})[0], 404)
        self.assertEqual(self.call('GET', '/v1/research', query='view=x')[0], 400)
        self.assertEqual(self.call('GET', '/v1/research', query='view=brief&view=brief')[0], 400)
        self.assertEqual(self.call('GET', f'/v1/research/works/not-a-uuid')[0], 400)
        self.assertEqual(self.call('GET', '/v1/research/works/00000000-0000-4000-8000-0000000000ff')[0], 404)
        self.assertEqual(self.call('GET', '/v1/research/operations/00000000-0000-4000-8000-0000000000fe')[0], 404)

    def test_command_and_receipt_routes(self):
        wid, vid = self.card['wid'], self.card['vid']
        cmd = {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
               'action': 'checkpoint', 'payload': {'vid': vid, 'stage': 3, 'text': '对照？', 'locator': '§3'}}
        status, receipt, headers = self.call('POST', '/v1/research/commands', body=cmd,
                                             scopes=('research:read', 'research:write'))
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'private, no-store')
        self.assertEqual(receipt['operationId'], OID)
        self.assertEqual(receipt['revision'], 1)
        self.assertNotIn('notes', receipt)
        # Replay is idempotent; lookup by operation id.
        self.assertEqual(self.call('POST', '/v1/research/commands', body=cmd,
                                   scopes=('research:write',))[1], receipt)
        status, got, _ = self.call('GET', f'/v1/research/operations/{OID}')
        self.assertEqual(status, 200)
        self.assertEqual(got, receipt)
        # Conflicts map to 409.
        stale = {'operationId': str(uuid4()), 'target': f'work:{wid}', 'expectedRevision': 0,
                 'action': 'setFlags', 'payload': {'saved': True, 'later': False}}
        status, err, _ = self.call('POST', '/v1/research/commands', body=stale, scopes=('research:write',))
        self.assertEqual(status, 409)
        self.assertEqual(err['code'], 'REVISION_CONFLICT')
        changed = dict(cmd, payload={'vid': vid, 'stage': 2, 'text': 'x', 'locator': ''})
        status, err, _ = self.call('POST', '/v1/research/commands', body=changed, scopes=('research:write',))
        self.assertEqual(status, 409)
        self.assertEqual(err['code'], 'OPERATION_CONFLICT')
        # Bad body / fields / duplicate JSON keys / bool-as-int.
        self.assertEqual(self.call('POST', '/v1/research/commands', body=[], scopes=('research:write',))[0], 400)
        self.assertEqual(self.call('POST', '/v1/research/commands', body=dict(cmd, extra=1),
                                   scopes=('research:write',))[0], 400)
        raw = json.dumps(cmd).replace('"expectedRevision": 0', '"expectedRevision": true').encode()
        status, _, _ = self.call('POST', '/v1/research/commands', raw_body=raw, scopes=('research:write',))
        self.assertEqual(status, 400)
        dup = b'{"operationId":"a","operationId":"b"}'
        status, _, _ = self.call('POST', '/v1/research/commands', raw_body=dup, scopes=('research:write',))
        self.assertEqual(status, 400)
        # Missing / bad content-length and oversize / non-utf8.
        status, _, _ = self.call('POST', '/v1/research/commands', body=cmd, scopes=('research:write',),
                                 content_length=None)
        self.assertEqual(status, 400)
        status, _, _ = self.call('POST', '/v1/research/commands', body=cmd, scopes=('research:write',),
                                 content_length='abc')
        self.assertEqual(status, 400)
        status, _, _ = self.call('POST', '/v1/research/commands', raw_body=b'x' * 70000,
                                 scopes=('research:write',))
        self.assertEqual(status, 413)
        status, _, _ = self.call('POST', '/v1/research/commands', raw_body=b'\xff\xfe',
                                 scopes=('research:write',))
        self.assertEqual(status, 400)

    def test_unexpected_exception_is_503_without_detail(self):
        def boom(*a, **kw):
            raise RuntimeError('secret detail')
        from service import research_app as module
        original = module._page
        module._page = boom
        try:
            status, body, headers = self.call('GET', '/v1/research')
            self.assertEqual(status, 503)
            self.assertEqual(body, {'error': 'unavailable'})
            self.assertNotIn('secret', json.dumps(body))
        finally:
            module._page = original

    def test_authorize_exception_is_503_and_reads_do_not_write(self):
        app = make_research_app(self.root, lambda env: (_ for _ in ()).throw(RuntimeError('x')), lambda: NOW_DT)
        status = []

        def sr(s, h):
            status.append(int(s.split()[0]))
        out = b''.join(app({'REQUEST_METHOD': 'GET', 'PATH_INFO': '/v1/research', 'QUERY_STRING': ''}, sr))
        self.assertEqual(status[0], 503)
        from farm_core.feed_schema import inventory
        def inv():
            with closing(connect(self.root)) as db:
                db.execute('BEGIN')
                try:
                    return inventory(db, 5)
                finally:
                    db.execute('ROLLBACK')
        before = inv()
        self.call('GET', '/v1/research')
        self.call('GET', f"/v1/research/works/{self.card['wid']}")
        self.call('GET', '/v1/research/preferences')
        self.call('GET', '/v1/research/objects')
        self.assertEqual(inv(), before)


if __name__ == '__main__':
    unittest.main()
