import json, sqlite3, tempfile, unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from datetime import datetime, timezone, timedelta
from farm_core.store import initialize
from farm_core.schedule_commands import apply, preview, Conflict, ValidationError
from farm_core.schedule_reader import read_day, read_management

NOW = datetime(2026, 12, 24, 10, 0, tzinfo=timezone(timedelta(hours=8)))
OP = '46c9cb25-7ac4-41ab-8407-ef85b5fcba80'
OP2 = 'b66c7743-8cfa-4f09-b87a-de597b10ff21'

RULE = dict(ruleId='demo-r', name='课程日', timezone='Asia/Shanghai',
            effectiveFrom='2026-12-24', effectiveUntil=None, weekdays=[4], enabled=True,
            slots=[dict(slotId='discuss', title='小组讨论', start='10:00', end='10:30', endDayOffset=0)])

def create_cmd(rule=RULE, op=OP, base='s0', **extra):
    out = dict(operationId=op, baseRevision=base, confirmed=True, action='create', rule=dict(rule))
    out.update(extra)
    return out

class Commands(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)

    def test_create_duplicate_conflict_and_stale(self):
        out = apply(self.root, create_cmd(), NOW)
        self.assertEqual((out['state'], out['revision'], out['ruleId']), ('committed', 's1', 'demo-r'))
        dup = apply(self.root, create_cmd(), NOW)
        self.assertEqual((dup['state'], dup['revision']), ('duplicate', 's1'))
        with self.assertRaises(Conflict) as err:
            apply(self.root, create_cmd(rule=dict(RULE, name='换名')), NOW)
        self.assertEqual(err.exception.code, 'OPERATION_ID_CONFLICT')
        with self.assertRaises(Conflict) as stale:
            apply(self.root, create_cmd(op='11111111-1111-4111-8111-111111111111', base='s0'), NOW)
        self.assertEqual(stale.exception.code, 'STALE_REVISION')
        with self.assertRaises(ValidationError):
            apply(self.root, create_cmd(op='22222222-2222-4222-8222-222222222222', base='s1', confirmed=False), NOW)

    def test_cancel_restore_and_next_week(self):
        apply(self.root, create_cmd(), NOW)
        off = dict(operationId=OP2, baseRevision='s1', confirmed=True, action='cancel',
                   ruleId='demo-r', localStartDate='2026-12-24', slotId='discuss')
        out = apply(self.root, off, NOW)
        self.assertEqual(out['revision'], 's2')
        self.assertEqual(read_day(self.root, '2026-12-24')['slots'], [])
        self.assertEqual(len(read_day(self.root, '2026-12-31')['slots']), 1)
        restore = dict(off, operationId='c66c7743-8cfa-4f09-b87a-de597b10ff21', baseRevision='s2', action='restore')
        out = apply(self.root, restore, NOW)
        self.assertEqual(out['revision'], 's3')
        self.assertEqual(len(read_day(self.root, '2026-12-24')['slots']), 1)
        with self.assertRaises(Conflict) as err:
            apply(self.root, dict(restore, operationId='d66c7743-8cfa-4f09-b87a-de597b10ff21', baseRevision='s3'), NOW)
        self.assertEqual(err.exception.code, 'TARGET_MISSING')

    def test_override_and_disable_require_existing(self):
        apply(self.root, create_cmd(), NOW)
        override = dict(operationId=OP2, baseRevision='s1', confirmed=True, action='override',
                        ruleId='demo-r', localStartDate='2026-12-24', slotId='discuss',
                        slot=dict(slotId='discuss', title='调整', start='11:00', end='11:30', endDayOffset=0))
        out = apply(self.root, override, NOW)
        self.assertEqual(out['revision'], 's2')
        self.assertEqual(read_day(self.root, '2026-12-24')['slots'][0]['title'], '调整')
        disable = dict(operationId='e66c7743-8cfa-4f09-b87a-de597b10ff21', baseRevision='s2', confirmed=True,
                       action='disable', ruleId='demo-r', effectiveFrom='2026-12-25')
        out = apply(self.root, disable, NOW)
        self.assertEqual(out['revision'], 's3')
        self.assertEqual(read_day(self.root, '2026-12-24')['slots'][0]['title'], '调整')
        self.assertEqual(read_day(self.root, '2026-12-31')['slots'], [])

    def test_failure_rolls_back_business_and_receipt(self):
        with patch('farm_core.schedule_commands._after_mutate', side_effect=RuntimeError('boom')):
            with self.assertRaises(RuntimeError):
                apply(self.root, create_cmd(), NOW)
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM schedule_rule').fetchone(), (0,))
            self.assertEqual(db.execute('SELECT rev FROM schedule_state').fetchone(), (0,))
            self.assertEqual(db.execute('SELECT count(*) FROM schedule_receipt').fetchone(), (0,))

    def test_preview_does_not_write(self):
        before = read_management(self.root, '2026-12-24')
        out = preview(self.root, create_cmd(), NOW)
        self.assertEqual(out['baseRevision'], 's0')
        self.assertEqual(len(out['preview']['slots']), 1)
        self.assertEqual(read_management(self.root, '2026-12-24'), before)
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT rev FROM schedule_state').fetchone(), (0,))

    def test_validation_rejects_bad_rule(self):
        for bad in [
            dict(RULE, weekdays=[]),
            dict(RULE, name=''),
            dict(RULE, weekdays=[8]),
            dict(RULE, slots=[]),
            dict(RULE, slots=[dict(slotId='a', title='x', start='10:00', end='10:00', endDayOffset=0)]),
            dict(RULE, slots=[dict(slotId='a', title='x', start='10:00', end=None, endDayOffset=1)]),
            dict(RULE, effectiveUntil='2026-12-01'),
        ]:
            with self.assertRaises(ValidationError):
                preview(self.root, create_cmd(rule=bad), NOW)
        with self.assertRaises(ValidationError):
            preview(self.root, dict(create_cmd(), unknown=True), NOW)
