from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest
from farm_core.store import initialize, connect
from farm_core.unit_of_work import write
from feed.repository import ingest
from feed.commands import canonical, apply_command
from feed.projection import HEADS
from feed.paging import intents_for, select_rows, stamp
from test_job_batch import batch, ROW
from test_job_digest import DAY, URL, report


class DiscoverTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        initialize(self.root)
        ingest(self.root, *batch(1))

    def run_op(self, n, base, action, value, source=1):
        req = dict(operationId=f'discover-test-{n:04d}', baseRevision=base,
                   sourceRevision=source, action=action, value=value)
        command = canonical(1, req)
        with write(self.root) as db:
            return apply_command(db, *command)

    def heads(self):
        with closing(connect(self.root)) as db:
            db.execute('BEGIN')
            rows = db.execute(HEADS, {'day': DAY}).fetchall()
            self.assertEqual(db.total_changes, 0)
            return rows

    def test_identity(self):
        self.run_op(1, 0, 'save', True)
        a = self.run_op(2, 1, 'position', '行为组')
        b = self.run_op(3, 2, 'position', '影像组')
        self.assertNotEqual(a['positionId'], b['positionId'])
        self.assertEqual(self.run_op(2, 1, 'position', '行为组'), a)
        with self.assertRaisesRegex(ValueError, 'position_exists'):
            self.run_op(4, 3, 'position', ' 行为组 ')
        self.assertEqual(len(self.heads()), 1)
        self.assertEqual(self.heads()[0][12], 2)
        self.assertEqual(self.heads()[0][5:8], (1, 'unread', 3))

    def test_revisions(self):
        a = self.run_op(1, 0, 'read', 'later')
        with self.assertRaisesRegex(ValueError, 'operation_conflict'):
            self.run_op(1, 0, 'save', True)
        with self.assertRaisesRegex(ValueError, 'revision_conflict'):
            self.run_op(2, 0, 'save', True)
        ingest(self.root, *batch(2, [dict(ROW, deadline='2027-01-01')], report()))
        self.assertEqual(self.run_op(1, 0, 'read', 'later'), a)
        with self.assertRaisesRegex(ValueError, 'revision_conflict'):
            self.run_op(3, 1, 'save', True)
        row = self.heads()[0]
        self.assertEqual(row[1], 2)
        self.assertEqual(row[3:9], (None, None, 0, 'later', 1, 1))
        self.run_op(4, 1, 'save', True, source=2)
        self.assertEqual(self.heads()[0][5:8], (1, 'later', 2))

    def test_delivery_and_repeat(self):
        ingest(self.root, *batch(2, delivery='failed'))
        ingest(self.root, *batch(3, ok=0))
        self.assertEqual(len(self.heads()), 1)
        self.assertEqual(self.heads()[0][13], 2)
        self.assertEqual(self.heads()[0][8], 1)

    def test_atomic(self):
        cmd = canonical(1, dict(operationId='discover-test-0001', baseRevision=0,
                                sourceRevision=1, action='position', value='甲'))
        with self.assertRaises(sqlite3.IntegrityError), write(self.root) as db:
            db.execute("""CREATE TEMP TRIGGER stop BEFORE INSERT ON feed_receipt
                          BEGIN SELECT RAISE(ABORT,'fixture'); END""")
            apply_command(db, *cmd)
        self.assertEqual(self.heads()[0][7], 0)
        self.assertEqual(self.heads()[0][12], 0)

    def test_intent_is_not_action(self):
        self.run_op(1, 0, 'save', True)
        self.run_op(2, 1, 'read', 'later')
        a = self.run_op(3, 2, 'intent', 'intend_apply')
        self.assertEqual(self.run_op(3, 2, 'intent', 'intend_apply'), a)
        self.assertEqual(self.heads()[0][5:8], (1, 'later', 3))
        with closing(connect(self.root)) as db:
            original = stamp(db, DAY, writable_schema=True)
            self.assertEqual(intents_for(db, v4=True), {1: 'intend_apply'})
            for table in ('position', 'application_ref', 'schedule_rule'):
                self.assertEqual(db.execute('SELECT count(*) FROM ' + table).fetchone(), (0,))
        self.run_op(4, 3, 'intent', 'not_now')
        with closing(connect(self.root)) as db:
            self.assertNotEqual(stamp(db, DAY, writable_schema=True), original)
            intents = intents_for(db, v4=True)
        self.assertEqual(select_rows(self.heads(), {'view': 'brief'}, DAY, intents)[1], [])
        self.assertEqual(len(select_rows(self.heads(), {'view': 'saved', 'intent': 'not_now'}, DAY, intents)[1]), 1)
        self.run_op(5, 4, 'intent', 'none')
        self.assertEqual(self.heads()[0][5:8], (1, 'later', 5))
        with closing(connect(self.root)) as db:
            self.assertEqual(intents_for(db, v4=True), {})

    def test_brief_priority(self):
        fresh = dict(ROW, first_seen=DAY, deadline=DAY)
        ingest(self.root, *batch(2, [dict(ROW, title='修订'), dict(fresh, url=URL+'?a'),
            dict(fresh, url=URL+'?b'), dict(ROW, url=URL+'?c')], report()))
        self.run_op(1, 0, 'intent', 'investigate', source=2)
        for n, item, action, value in [(2, 2, 'intent', 'interested'), (3, 3, 'read', 'later'), (4, 4, 'read', 'later')]:
            req = dict(operationId=f'discover-test-{n:04d}', baseRevision=0,
                       sourceRevision=1, action=action, value=value)
            with write(self.root) as db:
                apply_command(db, *canonical(item, req))
        with closing(connect(self.root)) as db:
            intents = intents_for(db, v4=True)
        counts, rows = select_rows(self.heads(), {'view': 'brief'}, DAY, intents)
        self.assertEqual(counts, dict(due=1, changed=1, fresh=1, later=1))
        self.assertEqual([row[0][0] for row in rows], [2, 1, 3, 4])
        narrowed, one = select_rows(self.heads(), {'view': 'brief', 'group': 'fresh'}, DAY, intents)
        self.assertEqual(narrowed, counts)
        self.assertEqual([row[0][0] for row in one], [3])

    def test_validation(self):
        for action, v in [('intent', 'applied'), ('intent', True), ('save', 1), ('read', 'applied'), ('position', '   '), ('position', 'x\ny')]:
            with self.assertRaisesRegex(ValueError, 'invalid'):
                self.run_op(1, 0, action, v)
