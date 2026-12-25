"""W3/W4: schedule history consistency, exceptions and bounded capacity."""
from contextlib import closing
from datetime import timedelta
from pathlib import Path
import sqlite3
import tempfile
import unittest
from uuid import uuid4

from farm_core.schedule_commands import apply, preview, Conflict, ValidationError
from farm_core.schedule_reader import read_day
from farm_core.store import initialize
from test_schedule_commands import RULE, NOW, create_cmd

DAY = '2026-12-24'
SLOT = RULE['slots'][0]


def cmd(action, rev, **extra):
    return dict(operationId=str(uuid4()), baseRevision=f's{rev}', confirmed=True, action=action, **extra)


def once(action, rev, **extra):
    return cmd(action, rev, ruleId=RULE['ruleId'], localStartDate=DAY, slotId=SLOT['slotId'], **extra)


class HistoryFixes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)
        self.before = NOW - timedelta(days=1)

    def inv(self):
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            return {t: db.execute(f'SELECT * FROM {t} ORDER BY 1,2').fetchall()
                    for t in ['schedule_state', 'schedule_rule', 'schedule_exception', 'schedule_receipt']}

    def start(self):
        self.assertEqual(apply(self.root, create_cmd(), self.before)['revision'], 's1')

    def reject(self, command, clock):
        before = self.inv()
        with self.assertRaises((Conflict, ValidationError)):
            apply(self.root, command, clock)
        self.assertEqual(before, self.inv())

    # H1: revising from a past effective date must be rejected when the day has started.
    def test_revise_past_effective_day_rejected(self):
        self.start()
        changed = dict(RULE, slots=[dict(SLOT, title='替换历史')])
        self.reject(cmd('revise', 1, rule=changed), NOW + timedelta(days=1))
        self.assertEqual(read_day(self.root, DAY)['slots'][0]['title'], SLOT['title'])

    def test_revise_from_next_day_keeps_history(self):
        self.start()
        tomorrow = '2026-12-25'
        changed = dict(RULE, effectiveFrom=tomorrow, name='新版本')
        out = apply(self.root, cmd('revise', 1, rule=changed), NOW + timedelta(days=1))
        self.assertEqual(out['revision'], 's2')
        self.assertEqual(read_day(self.root, DAY)['slots'][0]['title'], SLOT['title'])

    # H2: disabling today after the slot ended must not change today's projection.
    def test_disable_past_effective_day_rejected(self):
        self.start()
        self.reject(cmd('disable', 1, ruleId=RULE['ruleId'], effectiveFrom=DAY), NOW + timedelta(hours=2))
        self.assertEqual(len(read_day(self.root, DAY)['slots']), 1)

    def test_disable_from_tomorrow_allowed(self):
        self.start()
        out = apply(self.root, cmd('disable', 1, ruleId=RULE['ruleId'], effectiveFrom='2026-12-25'), NOW + timedelta(hours=2))
        self.assertEqual(out['revision'], 's2')
        self.assertEqual(read_day(self.root, DAY)['slots'][0]['title'], SLOT['title'])
        self.assertEqual(read_day(self.root, '2026-12-31')['slots'], [])

    # H3: moving a future slot into the past.
    def test_override_cannot_move_future_slot_into_past(self):
        self.start()
        self.reject(once('override', 1, slot=dict(SLOT, start='08:00', end='08:30')), NOW)

    def test_override_future_slot_ok_before_start(self):
        self.start()
        out = apply(self.root, once('override', 1, slot=dict(SLOT, title='提前', start='11:00', end='11:30')), NOW)
        self.assertEqual(out['revision'], 's2')
        self.assertEqual(read_day(self.root, DAY)['slots'][0]['title'], '提前')

    # H4: restore after the effective slot has started is rejected.
    def test_restore_after_start_rejected(self):
        self.start()
        apply(self.root, once('cancel', 1), self.before)
        self.reject(once('restore', 2), NOW + timedelta(hours=2))

    def test_restore_before_start_ok(self):
        self.start()
        apply(self.root, once('cancel', 1), self.before)
        out = apply(self.root, once('restore', 2), NOW)
        self.assertEqual(out['revision'], 's3')
        self.assertEqual(len(read_day(self.root, DAY)['slots']), 1)

    # H5: cancel uses the effective (overridden) start, not the rule's original start.
    def test_cancel_uses_effective_overridden_start(self):
        self.start()
        apply(self.root, once('override', 1, slot=dict(SLOT, start='08:00', end='08:30')), self.before)
        self.reject(once('cancel', 2), NOW)

    # H6: exception that becomes temporarily inapplicable must preview/require confirm when reactivated.
    def test_reactivation_requires_preview_and_confirmation(self):
        self.start()
        apply(self.root, once('override', 1, slot=dict(SLOT, title='仅此一次')), self.before)
        apply(self.root, cmd('revise', 2, rule=dict(RULE, weekdays=[5]), confirmAffected=True), self.before)
        self.assertFalse(read_day(self.root, DAY)['slots'])
        back = cmd('revise', 3, rule=RULE)
        impact = preview(self.root, back, self.before)['preview']
        self.assertEqual(impact['affectedExceptions'], 1)
        self.assertEqual(impact['affected'][0]['state'], 'reactivated')
        self.reject(back, self.before)
        confirmed = dict(back, confirmAffected=True)
        out = apply(self.root, confirmed, self.before)
        self.assertEqual(out['revision'], 's4')
        self.assertEqual(read_day(self.root, DAY)['slots'][0]['title'], '仅此一次')

    def test_still_applicable_cancel_not_reported_as_affected(self):
        self.start()
        apply(self.root, once('cancel', 1), self.before)
        changed = dict(RULE, slots=[dict(SLOT), dict(SLOT, slotId='other', title='额外')])
        impact = preview(self.root, cmd('revise', 2, rule=changed), self.before)['preview']
        self.assertEqual(impact['affectedExceptions'], 0)
        out = apply(self.root, cmd('revise', 2, rule=changed), self.before)
        self.assertEqual(out['revision'], 's3')

    def test_exception_becoming_inapplicable_reported(self):
        self.start()
        apply(self.root, once('override', 1, slot=dict(SLOT, title='仅此一次')), self.before)
        changed = dict(RULE, weekdays=[5])
        impact = preview(self.root, cmd('revise', 2, rule=changed), self.before)['preview']
        self.assertEqual(impact['affectedExceptions'], 1)
        self.assertEqual(impact['affected'][0]['state'], 'suspended')
        self.reject(cmd('revise', 2, rule=changed), self.before)
        out = apply(self.root, cmd('revise', 2, rule=changed, confirmAffected=True), self.before)
        self.assertEqual(out['revision'], 's3')

    # W4 H7: future boundary capacity.
    def test_future_boundary_capacity(self):
        future = '2027-01-07'
        for i, count in enumerate([12] * 10 + [8]):
            slots = [dict(SLOT, slotId=f's{j}') for j in range(count)]
            rule = dict(RULE, ruleId=f'future{i}', effectiveFrom=future, slots=slots)
            apply(self.root, create_cmd(rule=rule, op=str(uuid4()), base=f's{i}'), self.before)
        self.assertEqual(len(read_day(self.root, future)['slots']), 128)
        add = create_cmd(base='s11')
        before = self.inv()
        with self.assertRaises((Conflict, ValueError)):
            apply(self.root, add, self.before)
        self.assertEqual(before, self.inv())
        self.assertEqual(len(read_day(self.root, future)['slots']), 128)

    def test_legal_128_capacity_readable(self):
        future = '2027-01-07'
        rules = []
        for i, count in enumerate([12] * 10 + [8]):
            slots = [dict(SLOT, slotId=f'c{j}') for j in range(count)]
            rule = dict(RULE, ruleId=f'cap{i}', effectiveFrom=future, slots=slots)
            rules.append(rule)
            out = apply(self.root, create_cmd(rule=rule, op=str(uuid4()), base=f's{i}'), self.before)
            self.assertEqual(out['revision'], f's{i+1}')
        self.assertEqual(len(read_day(self.root, future)['slots']), 128)
        self.assertEqual(len(read_day(self.root, '2027-01-14')['slots']), 128)

    def test_far_future_rule_still_validated_even_after_window(self):
        # A rule effective 40 days later must still be checked at its boundary.
        far = '2027-02-04'
        for i, count in enumerate([12] * 10 + [8]):
            slots = [dict(SLOT, slotId=f'f{j}') for j in range(count)]
            rule = dict(RULE, ruleId=f'far{i}', effectiveFrom=far, slots=slots)
            apply(self.root, create_cmd(rule=rule, op=str(uuid4()), base=f's{i}'), self.before)
        before = self.inv()
        with self.assertRaises((Conflict, ValueError)):
            apply(self.root, create_cmd(base='s11'), self.before)
        self.assertEqual(before, self.inv())

    def test_idempotent_replay_still_works_after_time_passes(self):
        op = '46c9cb25-7ac4-41ab-8407-ef85b5fcba80'
        apply(self.root, create_cmd(op=op), self.before)
        replay = apply(self.root, create_cmd(op=op), NOW + timedelta(days=5))
        self.assertEqual(replay['state'], 'duplicate')
        self.assertEqual(replay['revision'], 's1')

    def test_history_datetime_equal_start_rejected(self):
        self.start()
        # Exactly at slot start: the node has begun and is history.
        self.reject(once('cancel', 1), datetime(2026, 12, 24, 10, 0, tzinfo=NOW.tzinfo))


from datetime import datetime
if __name__ == '__main__':
    unittest.main(verbosity=2)
