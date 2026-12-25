import tempfile, unittest
from contextlib import closing
from datetime import datetime, timezone, timedelta
from pathlib import Path
from farm_core.store import initialize, connect
from farm_core.feed_schema import inventory
from feed.repository import ingest
from feed.reader import page, detail
from test_job_batch import batch, ROW
from test_job_digest import DAY, URL, report

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone(timedelta(hours=8)))

class ReaderTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        initialize(self.root)

    def inv(self):
        with closing(connect(self.root)) as db:
            return inventory(db, 3)

    def test_empty_store(self):
        before = self.inv()
        p = page(self.root, {}, NOW)
        self.assertIsNone(p['latest'])
        self.assertEqual(p['asOfDay'], DAY)
        self.assertEqual(p['items'], [])
        self.assertEqual(p['briefCounts'], {'due': 0, 'changed': 0, 'fresh': 0, 'later': 0})
        self.assertEqual(self.inv(), before)

    def test_report_and_revision(self):
        ingest(self.root, *batch(1))
        ingest(self.root, *batch(2, [dict(ROW, deadline='2027-01-01')], report()))
        ingest(self.root, *batch(3, ok=0))
        p = page(self.root, {'view': 'all'}, NOW)
        self.assertEqual(p['todayMentions'], 1)
        self.assertEqual(p['latest']['status'], 'failed')
        self.assertEqual(p['matched'], 1)
        item = p['items'][0]
        self.assertEqual(item['sourceRevision'], 2)
        d = detail(self.root, int(item['itemId']), NOW)
        self.assertIsNone(d['evidence'])
        self.assertIsNone(d['city'])
        self.assertEqual(d['firstSeenDate'], '2026-12-20')
        self.assertEqual(d['deadlineDate'], '2027-01-01')

    def test_filters_and_groups(self):
        ingest(self.root, *batch(1))
        ingest(self.root, *batch(2, [dict(ROW, title='修订'), dict(ROW, url=URL+'?a', first_seen=DAY)], report()))
        p = page(self.root, {'view': 'all'}, NOW)
        self.assertEqual(p['matched'], 2)
        self.assertEqual(p['briefCounts'], None)
        self.assertEqual(page(self.root, {'view': 'all', 'q': '修订'}, NOW)['matched'], 1)
        self.assertEqual(page(self.root, {'view': 'all', 'q': '不存在'}, NOW)['matched'], 0)
        with self.assertRaises(Exception):
            page(self.root, {'view': 'brief', 'sort': 'recent'}, NOW)
        with self.assertRaises(Exception):
            page(self.root, {'view': 'all', 'group': 'due'}, NOW)
        with self.assertRaises(Exception):
            page(self.root, {'view': 'all', 'q': 'x'*65}, NOW)
