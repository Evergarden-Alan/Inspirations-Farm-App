import sqlite3, tempfile, unittest
from contextlib import closing
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from farm_core.store import initialize
from farm_core.schedule_reader import read_day, read_management
from farm_core.schedule_commands import apply as apply_cmd

NOW = datetime(2026, 12, 24, 10, 0, tzinfo=timezone(timedelta(hours=8)))
RULE = dict(ruleId='r1', name='课程', timezone='Asia/Shanghai', effectiveFrom='2026-12-24',
            effectiveUntil=None, weekdays=[4], enabled=True,
            slots=[dict(slotId='s', title='课', start='10:00', end='10:30', endDayOffset=0)])

class Reader(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)

    def test_read_day_does_not_write_and_returns_validated_shape(self):
        apply_cmd(self.root, dict(operationId='46c9cb25-7ac4-41ab-8407-ef85b5fcba80', baseRevision='s0', confirmed=True, action='create', rule=RULE), NOW)
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            before = db.total_changes
        day = read_day(self.root, '2026-12-24')
        self.assertEqual(day['date'], '2026-12-24')
        self.assertEqual(day['revision'], 's1')
        self.assertEqual(day['coverage'], 'complete')
        self.assertEqual(day['slots'][0]['title'], '课')
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            self.assertEqual(db.total_changes, before)
        mgmt = read_management(self.root, '2026-12-24')
        self.assertEqual(mgmt['revision'], 's1')
        self.assertEqual(mgmt['rules'][0]['ruleId'], 'r1')

    def test_corrupt_rule_body_is_not_swallowed(self):
        apply_cmd(self.root, dict(operationId='46c9cb25-7ac4-41ab-8407-ef85b5fcba80', baseRevision='s0', confirmed=True, action='create', rule=RULE), NOW)
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            db.execute("UPDATE schedule_rule SET body='not-json'")
            db.commit()
        with self.assertRaises(Exception):
            read_day(self.root, '2026-12-24')
