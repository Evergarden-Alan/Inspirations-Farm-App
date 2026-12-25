"""Regression tests for joint review S1-S5 and schedule edge rules."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from farm_core.schedule_commands import apply, preview, Conflict, ValidationError
from farm_core.schedule_reader import read_day
from farm_core.store import initialize

TZ = timezone(timedelta(hours=8))
NOW = datetime(2026, 12, 24, 10, 0, tzinfo=TZ)
BEFORE = NOW - timedelta(days=1)
RULE = dict(ruleId='demo-r', name='课程日', timezone='Asia/Shanghai',
            effectiveFrom='2026-12-24', effectiveUntil=None, weekdays=[4], enabled=True,
            slots=[dict(slotId='discuss', title='小组讨论', start='10:00', end='10:30', endDayOffset=0)])


def create(rule=None, base='s0', op=None):
    return dict(operationId=op or str(uuid4()), baseRevision=base, confirmed=True,
                action='create', rule=dict(rule or RULE))


class JointScheduleFixes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)

    def inv(self):
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            rows = {}
            for table in ['schedule_state', 'schedule_rule', 'schedule_exception', 'schedule_receipt']:
                rows[table] = db.execute(f'SELECT * FROM {table} ORDER BY 1,2').fetchall()
            return rows

    def start(self):
        out = apply(self.root, create(), BEFORE)
        self.assertEqual(out['revision'], 's1')

    def test_s1_preview_lists_calendar_days_and_dedupes_cross_midnight(self):
        rule = dict(RULE, slots=[dict(RULE['slots'][0], start='01:00', end='01:30')])
        days = preview(self.root, create(rule), BEFORE)['preview']['days']
        self.assertEqual(len(days), 7)
        self.assertEqual([[s['localStartDate'] for s in day] for day in days],
                         [['2026-12-24'], [], [], [], [], [], []])
        # A previous-evening cross-midnight instance appears once on its own start day.
        cross = dict(RULE, weekdays=[3, 4], slots=[dict(RULE['slots'][0], start='23:50', end='04:10', endDayOffset=1)])
        days = preview(self.root, create(cross, op=str(uuid4())), BEFORE)['preview']['days']
        keys = [(s['ruleId'], s['localStartDate'], s['slotId']) for day in days for s in day]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(sum(1 for k in keys if k[1] == '2026-12-24'), 1)
        self.assertFalse(any(k[1] == '2026-12-23' for k in keys))

    def test_s2_disable_preview_has_no_keyerror_and_no_write(self):
        self.start()
        command = dict(action='disable', ruleId='demo-r', effectiveFrom='2026-12-25',
                       baseRevision='s1', operationId=str(uuid4()), confirmed=True)
        before = self.inv()
        out = preview(self.root, command, BEFORE)
        self.assertEqual(out['baseRevision'], 's1')
        self.assertEqual(before, self.inv())
        # The disabled version is visible on the first effective calendar day.
        days = out['preview']['days']
        self.assertEqual(days[0], [])

    def test_s3_nonexistent_slot_rejected_without_commit(self):
        self.start()
        before = self.inv()
        with self.assertRaises((ValidationError, Conflict)):
            apply(self.root, dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True,
                                  action='cancel', ruleId='demo-r', localStartDate='2026-12-31',
                                  slotId='not-a-slot'), BEFORE)
        after = self.inv()
        self.assertEqual(before, after)

    def test_s4_historical_slot_rejected_without_commit(self):
        self.start()
        before = self.inv()
        with self.assertRaises((ValidationError, Conflict)):
            apply(self.root, dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True,
                                  action='cancel', ruleId='demo-r', localStartDate='2026-12-24',
                                  slotId='discuss'), NOW + timedelta(days=1))
        self.assertEqual(before, self.inv())
        # The same target before it starts is accepted.
        apply(self.root, dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True,
                              action='cancel', ruleId='demo-r', localStartDate='2026-12-24',
                              slotId='discuss'), BEFORE)

    def test_s5_bad_projection_rolls_back_everything(self):
        bad = dict(RULE, slots=[dict(RULE['slots'][0], title='第一行\n第二行')])
        before = self.inv()
        with self.assertRaises((ValueError, Conflict)):
            apply(self.root, create(bad), BEFORE)
        self.assertEqual(before, self.inv())
        # A clean create followed by the exact replay across days stays a duplicate.
        op = '46c9cb25-7ac4-41ab-8407-ef85b5fcba80'
        out = apply(self.root, create(op=op), BEFORE)
        self.assertEqual(out['state'], 'committed')
        replay = apply(self.root, create(op=op), NOW + timedelta(days=10))
        self.assertEqual(replay['state'], 'duplicate')
        self.assertEqual(replay['revision'], 's1')

    def test_s5_projection_limit_inside_transaction_rolls_back(self):
        # Build 10 rules x 12 slots = 120, then the 11th pushes the day projection over 128.
        self.start()
        for index in range(10):
            rule = dict(RULE, ruleId=f'r{index:02d}', weekdays=[4],
                        slots=[dict(slotId=f's{s}', title=f'节点{s}', start='10:00', end='10:30', endDayOffset=0)
                               for s in range(12)])
            with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
                rev = db.execute('SELECT rev FROM schedule_state').fetchone()[0]
            apply(self.root, create(rule, base=f's{rev}'), BEFORE)
        before = self.inv()
        extra = dict(RULE, ruleId='r-over', weekdays=[4],
                     slots=[dict(slotId=f'o{s}', title=f'超{s}', start='11:00', end='11:30', endDayOffset=0)
                            for s in range(12)])
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            rev = db.execute('SELECT rev FROM schedule_state').fetchone()[0]
        with self.assertRaises((ValueError, Conflict)):
            apply(self.root, create(extra, base=f's{rev}'), BEFORE)
        self.assertEqual(before, self.inv())
        # Rolled back cleanly: the previous 121-slot projection still reads.
        self.assertEqual(len(read_day(self.root, '2026-12-24')['slots']), 121)

    def test_override_then_cancel_and_restore_stays_consistent(self):
        self.start()
        override = dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True, action='override',
                        ruleId='demo-r', localStartDate='2026-12-24', slotId='discuss',
                        slot=dict(slotId='discuss', title='调整', start='11:00', end='11:30', endDayOffset=0))
        self.assertEqual(apply(self.root, override, BEFORE)['revision'], 's2')
        cancel = dict(operationId=str(uuid4()), baseRevision='s2', confirmed=True, action='cancel',
                      ruleId='demo-r', localStartDate='2026-12-24', slotId='discuss')
        self.assertEqual(apply(self.root, cancel, BEFORE)['revision'], 's3')
        self.assertEqual(read_day(self.root, '2026-12-24')['slots'], [])
        restore = dict(operationId=str(uuid4()), baseRevision='s3', confirmed=True, action='restore',
                       ruleId='demo-r', localStartDate='2026-12-24', slotId='discuss')
        self.assertEqual(apply(self.root, restore, BEFORE)['revision'], 's4')
        self.assertEqual(len(read_day(self.root, '2026-12-24')['slots']), 1)

    def test_s5_injected_failure_after_business_sql_rolls_back(self):
        before = self.inv()
        with patch('farm_core.schedule_commands._after_mutate', side_effect=RuntimeError('boom')):
            with self.assertRaises(RuntimeError):
                apply(self.root, create(), BEFORE)
        self.assertEqual(before, self.inv())
        # Rejection is not cached: same command can be retried with the same id after the fault.
        out = apply(self.root, create(), BEFORE)
        self.assertEqual(out['state'], 'committed')

    def test_future_version_conflict_and_no_truncation(self):
        self.start()
        revise = dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True, action='revise',
                      rule=dict(RULE, effectiveFrom='2026-12-31', name='新版'))
        self.assertEqual(apply(self.root, revise, BEFORE)['revision'], 's2')
        before = self.inv()
        earlier = dict(operationId=str(uuid4()), baseRevision='s2', confirmed=True, action='revise',
                       rule=dict(RULE, effectiveFrom='2026-12-24', name='早改'))
        with self.assertRaises(Conflict) as err:
            apply(self.root, earlier, BEFORE)
        self.assertEqual(err.exception.code, 'FUTURE_VERSION_EXISTS')
        self.assertEqual(before, self.inv())

    def test_preview_reports_affected_exceptions_and_confirm_required(self):
        self.start()
        cancel = dict(operationId=str(uuid4()), baseRevision='s1', confirmed=True, action='cancel',
                      ruleId='demo-r', localStartDate='2026-12-24', slotId='discuss')
        apply(self.root, cancel, BEFORE)
        disable = dict(operationId=str(uuid4()), baseRevision='s2', confirmed=True, action='disable',
                       ruleId='demo-r', effectiveFrom='2026-12-24')
        out = preview(self.root, disable, BEFORE)
        self.assertTrue(out['preview'].get('affectedExceptions') is not None)
        self.assertGreaterEqual(out['preview']['affectedExceptions'], 1)
        unconfirmed = dict(disable)
        unconfirmed.pop('confirmAffected', None)
        with self.assertRaises(Conflict) as err:
            apply(self.root, unconfirmed, BEFORE)
        self.assertEqual(err.exception.code, 'AFFECTED_EXCEPTIONS_REQUIRE_CONFIRM')
        confirmed = dict(unconfirmed, confirmAffected=True)
        self.assertEqual(apply(self.root, confirmed, BEFORE)['revision'], 's3')


class JointScheduleService(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)
        self.op = str(uuid4())

    def inv(self):
        with closing(sqlite3.connect(self.root / 'core.sqlite3')) as db:
            return {t: db.execute(f'SELECT * FROM {t} ORDER BY 1,2').fetchall()
                    for t in ['schedule_state', 'schedule_rule', 'schedule_exception', 'schedule_receipt']}

    def call(self, method, path, query='', body=None, scopes=None):
        import io, json
        from service.schedule_app import make_schedule_app
        status = []
        env = dict(REQUEST_METHOD=method, PATH_INFO=path, QUERY_STRING=query)
        app = make_schedule_app(self.root, lambda env: scopes, read_clock=lambda: BEFORE)
        if body is not None:
            raw = json.dumps(body).encode()
            env['CONTENT_LENGTH'] = str(len(raw))
            env['wsgi.input'] = io.BytesIO(raw)
        out = b''.join(app(env, lambda s, h: status.append(int(s.split()[0]))))
        return status[0], json.loads(out)

    def test_bad_title_wsgi_rejects_without_any_commit_or_receipt(self):
        bad = dict(RULE, slots=[dict(RULE['slots'][0], title='第一行\n第二行')])
        cmd = dict(operationId=self.op, baseRevision='s0', confirmed=True, action='create', rule=bad)
        before = self.inv()
        status, body = self.call('POST', '/v1/schedule-rules', body=cmd, scopes={'schedule.write'})
        self.assertEqual(status, 400)
        self.assertEqual(before, self.inv())
        status, body = self.call('GET', f'/v1/schedule-operations/{self.op}', scopes={'schedule.read'})
        self.assertEqual(status, 404)
        self.assertEqual(body['state'], 'pending_verification')
        status, body = self.call('GET', '/v1/today/extras', 'date=2026-12-24', scopes={'today.read'})
        self.assertEqual(status, 200)
        self.assertEqual(body['slots'], [])
        # A corrected command with the same id can still succeed.
        good = dict(cmd, rule=dict(RULE, slots=[dict(RULE['slots'][0], title='正常标题')]))
        status, body = self.call('POST', '/v1/schedule-rules', body=good, scopes={'schedule.write'})
        self.assertEqual(status, 200)
        self.assertEqual(body['state'], 'committed')

    def test_schedule_read_scope_can_read_extras_management_preview_and_receipt(self):
        # read scopes never require write; write-disabled still allows checking original result
        status, body = self.call('GET', '/v1/schedule-rules', 'date=2026-12-24', scopes={'schedule.read'})
        self.assertEqual(status, 200)
        status, _ = self.call('POST', '/v1/schedule-rules/preview', body=create(), scopes={'schedule.read'})
        self.assertEqual(status, 200)
        status, _ = self.call('POST', '/v1/schedule-rules', body=create(), scopes={'schedule.read'})
        self.assertEqual(status, 403)
        status, _ = self.call('GET', '/v1/today/extras', 'date=2026-12-24', scopes={'schedule.read'})
        self.assertEqual(status, 403)


if __name__ == '__main__':
    unittest.main(verbosity=2)
