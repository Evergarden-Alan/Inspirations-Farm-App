from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest.mock import patch
import json
import sqlite3
import unittest
from farm_core.feed_schema import inventory
from farm_core.store import initialize, connect
from farm_core.unit_of_work import write
from farm_core.snapshot import backup, restore
from feed import repository as repo
from test_job_batch import ROW, batch
from test_job_digest import URL, report


class RepositoryTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / 'current'
        self.root.mkdir(mode=0o700)
        initialize(self.root)

    def rows(self, sql):
        with closing(connect(self.root)) as db:
            return db.execute(sql).fetchall()

    def load(self, n, *args, **kw):
        return repo.ingest(self.root, *batch(n, *args, **kw))

    def test_replay_before_watermark(self):
        a = self.load(1)
        self.assertEqual(a, self.load(1))
        b = self.load(3, digest=report(), delivery='failed')
        self.assertEqual((b['observed'], b['inserted'], b['revised'], b['reported']), (1,0,0,0))
        self.assertEqual(self.load(1), a)
        with self.assertRaisesRegex(ValueError, 'run_conflict'):
            self.load(1, digest=report())
        for seq in (2, 3):
            with self.assertRaisesRegex(ValueError, 'stale_sequence'):
                self.load(seq, run_id='job-other')
        self.assertEqual(self.rows('SELECT count(*) FROM feed_observation'), [(2,)])
        self.assertEqual(self.rows('SELECT count(*) FROM feed_revision'), [(1,)])

    def test_isolation_and_recovery(self):
        self.load(1)
        self.assertEqual(self.rows('SELECT * FROM position'), [])
        with write(self.root) as db:
            db.execute("INSERT INTO feed_user VALUES(1,1,'later',7,'ref')")
            db.execute("INSERT INTO position VALUES('p1',1,'A'),('p2',1,'B')")
            db.execute("INSERT INTO application_ref VALUES('a','p2','synthetic.md','v7')")
        def state():
            return [self.rows('SELECT * FROM '+t+' ORDER BY 1,2') for t in
                    ('feed_user','position','application_ref','schedule_state')]
        before = state()
        changed = dict(ROW, first_seen='2026-12-21', title='修订', deadline='2027-01-20', saved=False)
        self.assertEqual(self.load(2, [changed], report())['revised'], 1)
        self.assertEqual(self.load(3, [ROW,changed,ROW])['status'], 'failed')
        self.assertEqual(self.load(4, [], report())['observed'], 0)
        self.assertEqual(self.load(5, ok=0)['status'], 'failed')
        self.assertEqual(before, state())
        self.assertEqual(self.rows('SELECT revision,first_seen_at FROM feed_item'), [(2,None)])
        item = json.loads(self.rows('SELECT payload FROM feed_revision WHERE revision=2')[0][0])
        self.assertEqual((item['deadlineDate'],item['firstSeenDate']), ('2027-01-20','2026-12-20'))
        self.assertNotIn('saved', item)
        self.assertEqual(self.rows('SELECT revision FROM feed_observation WHERE evidence IS NOT NULL'), [(1,)])
        self.assertEqual(self.rows('SELECT count(DISTINCT item_id),count(*) FROM position'), [(1,2)])
        with closing(connect(self.root)) as db:
            baseline = inventory(db, 3)
        backup(self.root, self.base/'backup')
        restore(self.base/'backup', self.base/'restored')
        self.root = self.base/'restored'
        with closing(connect(self.root)) as db:
            self.assertEqual(inventory(db, 3), baseline)
        self.assertEqual(state(), before)
        self.assertEqual(self.load(1)['inserted'], 1)
        self.assertEqual(self.rows('SELECT count(*) FROM feed_run'), [(5,)])

    def test_bad_neighbor_and_older_date(self):
        self.load(1)
        new = dict(ROW, url=URL+'?k')
        res = self.load(2, [dict(ROW, first_seen='2026-12-01'), None, new, new], report(new['url']))
        self.assertEqual(res, dict(runId='job-2',status='partial',delivery='unknown',
                                  inserted=1, revised=1, observed=2, reported=1, issues=1))
        self.assertEqual(self.rows('SELECT part,line,code FROM feed_issue'), [('ledger',2,'fields')])
        self.assertEqual(json.loads(self.rows('SELECT payload FROM feed_revision WHERE revision=2')[0][0])['firstSeenDate'], '2026-12-01')

    def test_failure_and_lock(self):
        from contextlib import contextmanager
        @contextmanager
        def inject(*args, **kw):
            with write(*args, **kw) as db:
                db.execute("""CREATE TEMP TRIGGER inject BEFORE INSERT ON feed_issue
                    BEGIN SELECT RAISE(ABORT,'fixture_failure'); END""")
                yield db
        with patch.object(repo, 'write', inject), self.assertRaisesRegex(sqlite3.IntegrityError, 'fixture_failure'):
            self.load(1, [ROW,None])
        for table in ('feed_run','feed_item','feed_revision','feed_observation','feed_issue'):
            self.assertEqual(self.rows('SELECT count(*) FROM '+table), [(0,)])
        with write(self.root) as db:
            with self.assertRaises(sqlite3.OperationalError):
                repo.ingest(self.root, *batch(1, [ROW,None]), timeout=0.01)
        self.assertEqual(self.load(1, [ROW,None])['inserted'], 1)

    def test_duplicate_writers(self):
        barrier = Barrier(2, timeout=5)
        def racing(*args, **kw):
            barrier.wait()
            return write(*args, **kw)
        with patch.object(repo, 'write', racing), ThreadPoolExecutor(2) as pool:
            a, b = pool.map(self.load, [1,1])
        self.assertEqual(a,b)
        self.assertEqual(self.rows('SELECT count(*) FROM feed_run'), [(1,)])

    def test_stale_plan(self):
        def race(*args, **kw):
            with patch.object(repo, 'write', write):
                self.load(1)
            return write(*args, **kw)
        with patch.object(repo, 'write', race), self.assertRaisesRegex(ValueError, 'retry_snapshot'):
            self.load(2)
        self.assertEqual(self.load(2)['inserted'], 0)

    def test_next_day_is_not_another_discovery(self):
        self.load(1)
        tomorrow = report().replace(b'2026-12-24', b'2026-12-25')
        b = self.load(2, [ROW], tomorrow, day='2026-12-25')
        self.assertEqual((b['observed'],b['reported'],b['inserted'],b['revised']), (1,0,0,0))
        self.assertEqual(self.rows('SELECT count(*) FROM feed_revision'), [(1,)])
        c = self.load(3, [dict(ROW, title='不可写入')], ok=0)
        self.assertEqual(c['status'], 'failed')
        with self.assertRaisesRegex(ValueError, 'stale_sequence'):
            self.load(3, run_id='job-replacement')
        self.assertEqual(self.rows('SELECT revision FROM feed_item'), [(1,)])

    def test_file_to_store(self):
        from feed.fixture_source import read_fixture
        seal, raw, digest = batch(1)
        source = self.base/'input'
        source.mkdir(mode=0o700)
        (source/'digests').mkdir(mode=0o700)
        ledger = source/'seen_jobs.json'
        ledger.write_bytes(raw)
        (source/'digests'/(seal.day+'.md')).write_bytes(digest)
        result = repo.ingest(self.root, seal, *read_fixture(source, seal))
        self.assertEqual(result['inserted'], 1)
        with closing(connect(self.root)) as db:
            baseline = inventory(db, 3)
        ledger.write_bytes(raw+b' ')
        with self.assertRaisesRegex(ValueError, 'unsealed_input'):
            repo.ingest(self.root, seal, *read_fixture(source, seal))
        with closing(connect(self.root)) as db:
            self.assertEqual(inventory(db, 3), baseline)
