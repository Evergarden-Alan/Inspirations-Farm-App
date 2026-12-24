import json, tempfile, unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from farm_core.store import connect, DB, initialize
from farm_core.schedule_commands import apply
from farm_core.schedule_reader import read_day
from farm_core.snapshot import backup, restore

NOW = datetime(2026, 12, 24, 10, 0, tzinfo=timezone(timedelta(hours=8)))
RULE = dict(ruleId='r1', name='课程', timezone='Asia/Shanghai', effectiveFrom='2026-12-24',
            effectiveUntil=None, weekdays=[4], enabled=True,
            slots=[dict(slotId='s', title='课', start='10:00', end='10:30', endDayOffset=0)])
CREATE = dict(operationId='46c9cb25-7ac4-41ab-8407-ef85b5fcba80', baseRevision='s0', confirmed=True, action='create', rule=RULE)
CANCEL = dict(operationId='b66c7743-8cfa-4f09-b87a-de597b10ff21', baseRevision='s1', confirmed=True, action='cancel',
              ruleId='r1', localStartDate='2026-12-24', slotId='s')

class K5(unittest.TestCase):
    def test_backup_restore_replay_keeps_rules_exceptions_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            live = base / 'live'; saved = base / 'saved'; restored = base / 'restored'
            live.mkdir(mode=0o700)
            initialize(live)
            apply(live, CREATE, NOW)
            apply(live, CANCEL, NOW)
            self.assertEqual(read_day(live, '2026-12-24')['slots'], [])
            backup(live, saved)
            restore(saved, restored)
            for root in (saved, restored):
                with closing(connect(root)) as db:
                    self.assertEqual(db.execute('SELECT rev FROM schedule_state').fetchone(), (2,))
                    self.assertEqual(db.execute('SELECT count(*) FROM schedule_rule').fetchone(), (1,))
                    self.assertEqual(db.execute('SELECT count(*) FROM schedule_exception').fetchone(), (1,))
                    self.assertEqual(db.execute('SELECT count(*) FROM schedule_receipt').fetchone(), (2,))
                self.assertEqual(read_day(root, '2026-12-24')['slots'], [])
                self.assertEqual(len(read_day(root, '2026-12-31')['slots']), 1)
            # replay original operation id returns duplicate and does not write
            duplicate = apply(restored, CREATE, NOW)
            self.assertEqual(duplicate['state'], 'duplicate')
            self.assertEqual(duplicate['revision'], 's1')
            self.assertEqual(apply(restored, CANCEL, NOW)['state'], 'duplicate')
            with closing(connect(restored)) as db:
                self.assertEqual(db.execute('SELECT rev FROM schedule_state').fetchone(), (2,))
                self.assertEqual(db.execute('SELECT count(*) FROM schedule_receipt').fetchone(), (2,))
