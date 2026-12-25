import io, json, tempfile, unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from farm_core.store import initialize
from service.feed_app import make_feed_app
from feed.repository import ingest
from test_job_batch import batch

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone(timedelta(hours=8)))

class FeedService(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve(); initialize(self.root); ingest(self.root, *batch(1))

    def call(self, method, path, query='', body=None, scopes=None):
        app = make_feed_app(self.root, lambda env: scopes, lambda: NOW)
        env = dict(REQUEST_METHOD=method, PATH_INFO=path, QUERY_STRING=query)
        if body is not None:
            raw = json.dumps(body).encode(); env['CONTENT_LENGTH'] = str(len(raw)); env['wsgi.input'] = io.BytesIO(raw)
        status = []
        out = b''.join(app(env, lambda s, h: status.append(int(s.split()[0]))))
        return status[0], json.loads(out)

    def test_read_scopes_and_validation(self):
        self.assertEqual(self.call('GET', '/v1/feed', scopes=None)[0], 401)
        self.assertEqual(self.call('GET', '/v1/feed', scopes={'feed.write'})[0], 403)
        status, data = self.call('GET', '/v1/feed', 'view=all', scopes={'feed.read'})
        self.assertEqual(status, 200); self.assertEqual(data['matched'], 1)
        self.assertEqual(self.call('GET', '/v1/feed', 'limit=21', scopes={'feed.read'})[0], 400)
        self.assertEqual(self.call('GET', '/v1/feed', 'view=bad', scopes={'feed.read'})[0], 400)
        self.assertEqual(self.call('GET', '/v1/feed/999', scopes={'feed.read'})[0], 404)
        self.assertEqual(self.call('GET', '/v1/feed/1', scopes={'feed.read'})[0], 200)

    def test_write_and_receipt(self):
        self.assertEqual(self.call('POST', '/v1/feed/1/state', body={}, scopes={'feed.read'})[0], 403)
        body = dict(operationId='discover-test-0001', baseRevision=0, sourceRevision=1, action='save', value=True)
        status, receipt = self.call('POST', '/v1/feed/1/state', body=body, scopes={'feed.write'})
        self.assertEqual(status, 200); self.assertEqual(receipt['appliedRevision'], 1)
        status, replay = self.call('POST', '/v1/feed/1/state', body=body, scopes={'feed.write'})
        self.assertEqual(replay, receipt)
        status, got = self.call('GET', '/v1/feed/operations/discover-test-0001', scopes={'feed.read'})
        self.assertEqual(status, 200); self.assertEqual(got['operationId'], 'discover-test-0001')
        self.assertEqual(self.call('GET', '/v1/feed/operations/nope000000000000', scopes={'feed.read'})[0], 404)
        self.assertEqual(self.call('POST', '/v1/feed/1/positions', body=dict(body, action='save'), scopes={'feed.write'})[0], 400)
