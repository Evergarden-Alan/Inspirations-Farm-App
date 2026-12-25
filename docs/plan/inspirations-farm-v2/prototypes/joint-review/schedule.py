"""Offline A1c schedule contract probes. Only synthetic data and temp databases."""
from contextlib import closing
from datetime import timedelta
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from uuid import uuid4

CORE = Path(__file__).resolve().parent.parents[4] / 'personal-core'
sys.path[:0] = [str(CORE), str(CORE / 'tests')]
from farm_core.feed_schema import inventory
from farm_core.schedule_commands import apply, preview, Conflict, ValidationError
from farm_core.store import initialize, connect
from test_schedule_commands import RULE, NOW, create_cmd


class Agenda(unittest.TestCase):
    def setUp(self):
        t = TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = Path(t.name).resolve()
        initialize(self.root)
        self.before = NOW - timedelta(days=1)

    def inv(self):
        with closing(connect(self.root)) as db:
            return inventory(db, 5)

    def start(self):
        self.assertEqual(apply(self.root, create_cmd(), self.before)['revision'], 's1')

    def test_s1_calendar_preview(self):
        rule = dict(RULE, slots=[dict(RULE['slots'][0], start='01:00', end='01:30')])
        days = preview(self.root, create_cmd(rule=rule), self.before)['preview']['days']
        self.assertEqual(len(days), 7)
        self.assertEqual([[s['localStartDate'] for s in day] for day in days],
                         [['2026-12-24'], [], [], [], [], [], []])

    def test_s2_disable_preview(self):
        self.start()
        command = dict(action='disable', ruleId='demo-r', effectiveFrom='2026-12-25',
                       baseRevision='s1', operationId=str(uuid4()), confirmed=True)
        before = self.inv()
        self.assertEqual(preview(self.root, command, self.before)['baseRevision'], 's1')
        self.assertEqual(before, self.inv())

    def assert_rejected(self, cmd, clock):
        before = self.inv()
        with self.assertRaises((ValidationError, Conflict)):
            apply(self.root, cmd, clock)
        self.assertEqual(before, self.inv())

    def test_s3_nonexistent_slot(self):
        self.start()
        self.assert_rejected(dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True,
                                  action='cancel', ruleId='demo-r', localStartDate='2026-12-31',
                                  slotId='not-a-slot'), self.before)

    def test_s4_no_retroactive_cancellation(self):
        self.start()
        self.assert_rejected(dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True,
                                  action='cancel', ruleId='demo-r', localStartDate='2026-12-24',
                                  slotId='discuss'), NOW + timedelta(days=1))

    def test_s5_rejection_never_commits(self):
        # Same non-displayable title that the projection rejects. Inspect all tables even on error.
        bad = dict(RULE, slots=[dict(RULE['slots'][0], title='第一行\n第二行')])
        before = self.inv()
        with self.assertRaises((ValueError, Conflict)):
            apply(self.root, create_cmd(rule=bad), self.before)
        after = self.inv()
        self.assertEqual([key for key in before if before[key] != after[key]], [])


if __name__ == '__main__':
    unittest.main(verbosity=2)
