"""Schedule history review: only synthetic commands and temporary v5 stores."""
from datetime import timedelta
from pathlib import Path
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'joint-review'))
import schedule as prior
from farm_core.schedule_commands import apply, preview, Conflict, ValidationError
from farm_core.schedule_reader import read_day
from test_schedule_commands import RULE, NOW, create_cmd

DAY = RULE['effectiveFrom']  # 2026-12-24, Thursday; NOW = 09:00, original slot 10:00–10:30.
SLOT = RULE['slots'][0]


def cmd(action, rev, **extra):
    return dict(operationId=str(uuid4()), baseRevision=f's{rev}', confirmed=True, action=action, **extra)


def once(action, rev, **extra):
    return cmd(action, rev, ruleId=RULE['ruleId'], localStartDate=DAY, slotId=SLOT['slotId'], **extra)


class History(unittest.TestCase):
    setUp = prior.Agenda.setUp
    inv = prior.Agenda.inv
    start = prior.Agenda.start

    def reject(self, command, clock):
        before = self.inv()
        old = read_day(self.root, DAY)
        try:
            receipt = apply(self.root, command, clock)
        except (Conflict, ValidationError):
            self.assertEqual(before, self.inv())
            return
        self.fail(f"unexpected {receipt['state']} {receipt['revision']}: {old['slots']} -> {read_day(self.root, DAY)['slots']}")

    def test_h1_revise_after_start(self):
        self.start()
        changed = dict(RULE, slots=[dict(SLOT, title='替换历史')])
        self.reject(cmd('revise', 1, rule=changed), NOW + timedelta(days=1))

    def test_h2_disable_after_start(self):
        self.start()
        self.reject(cmd('disable', 1, ruleId=RULE['ruleId'], effectiveFrom=DAY), NOW + timedelta(hours=2))

    def test_h3_move_to_past(self):
        self.start()
        self.reject(once('override', 1, slot=dict(SLOT, start='08:00', end='08:30')), NOW)

    def test_h4_restore_after_start(self):
        self.start()
        apply(self.root, once('cancel', 1), NOW)
        self.reject(once('restore', 2), NOW + timedelta(hours=2))

    def test_h5_current_override_already_started(self):
        self.start()
        apply(self.root, once('override', 1, slot=dict(SLOT, start='08:00', end='08:30')), self.before)
        self.reject(once('cancel', 2), NOW)

    def test_h6_reactivation_requires_preview_and_confirmation(self):
        self.start()
        apply(self.root, once('override', 1, slot=dict(SLOT, title='仅此一次')), self.before)
        apply(self.root, cmd('revise', 2, rule=dict(RULE, weekdays=[5]), confirmAffected=True), self.before)
        self.assertFalse(read_day(self.root, DAY)['slots'])
        back = cmd('revise', 3, rule=RULE)
        impact = preview(self.root, back, self.before)['preview']
        with self.subTest('visible'):
            self.assertEqual(impact['affectedExceptions'], 1)
        with self.subTest('confirmation'):
            self.reject(back, self.before)

    def test_h7_future_boundary_capacity(self):
        # A future week already has 128 slots. Today's normal weekly rule must not break that read.
        future = '2027-01-07'
        for i, count in enumerate([12] * 10 + [8]):
            slots = [dict(SLOT, slotId=f's{j}') for j in range(count)]
            rule = dict(RULE, ruleId=f'future{i}', effectiveFrom=future, slots=slots)
            apply(self.root, create_cmd(rule=rule, op=str(uuid4()), base=f's{i}'), self.before)
        self.assertEqual(len(read_day(self.root, future)['slots']), 128)
        add = create_cmd(base='s11')
        before = self.inv()
        try:
            apply(self.root, add, self.before)
        except (Conflict, ValueError):
            self.assertEqual(before, self.inv())
        self.assertEqual(len(read_day(self.root, future)['slots']), 128)
        self.assertEqual(before, self.inv())


if __name__ == '__main__':
    unittest.main(verbosity=2)
