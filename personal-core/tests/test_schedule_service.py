import json, tempfile, unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from farm_core.store import initialize
from farm_core.schedule_commands import preview as preview_cmd, apply as apply_cmd
from service.schedule_app import make_schedule_app

NOW = datetime(2026, 12, 24, 10, 0, tzinfo=timezone(timedelta(hours=8)))
RULE = dict(ruleId='demo-r', name='课程日', timezone='Asia/Shanghai', effectiveFrom='2026-12-24',
            effectiveUntil=None, weekdays=[4], enabled=True,
            slots=[dict(slotId='discuss', title='小组讨论', start='10:00', end='10:30', endDayOffset=0)])

def create_body(base='s0'):
    return dict(operationId='46c9cb25-7ac4-41ab-8407-ef85b5fcba80', baseRevision=base,
                confirmed=True, action='create', rule=RULE)

class ScheduleService(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)

    def call(self, app, method, path, query='', body=None, scopes=None):
        status = []
        env = dict(REQUEST_METHOD=method, PATH_INFO=path, QUERY_STRING=query)
        app = make_schedule_app(self.root, lambda env: scopes, read_clock=lambda: NOW)
        if body is not None:
            raw = json.dumps(body).encode()
            env['CONTENT_LENGTH'] = str(len(raw))
            env['wsgi.input'] = __import__('io').BytesIO(raw)
        out = b''.join(app(env, lambda s, h: status.append(int(s.split()[0]))))
        return status[0], json.loads(out)

    def test_scope_split_read_and_write(self):
        # today.read-only can read extras but cannot management or write
        status, body = self.call(None, 'GET', '/v1/today/extras', 'date=2026-12-24', scopes={'today.read'})
        self.assertEqual(status, 200)
        self.assertEqual(body['slots'], [])
        status, _ = self.call(None, 'GET', '/v1/schedule-rules', 'date=2026-12-24', scopes={'today.read'})
        self.assertEqual(status, 403)
        status, _ = self.call(None, 'POST', '/v1/schedule-rules', body=create_body(), scopes={'today.read'})
        self.assertEqual(status, 403)
        # schedule.read can preview and read management but not write
        status, body = self.call(None, 'POST', '/v1/schedule-rules/preview', body=create_body(), scopes={'schedule.read'})
        self.assertEqual(status, 200)
        self.assertEqual(body['baseRevision'], 's0')
        status, _ = self.call(None, 'POST', '/v1/schedule-rules', body=create_body(), scopes={'schedule.read'})
        self.assertEqual(status, 403)
        # schedule.write commits once
        status, body = self.call(None, 'POST', '/v1/schedule-rules', body=create_body(), scopes={'schedule.write'})
        self.assertEqual(status, 200)
        self.assertEqual(body['revision'], 's1')
        status, body = self.call(None, 'GET', '/v1/schedule-rules', 'date=2026-12-24', scopes={'schedule.read'})
        self.assertEqual(status, 200)
        self.assertEqual(body['rules'][0]['ruleId'], 'demo-r')

    def test_conflicts_and_missing_confirmation(self):
        status, body = self.call(None, 'POST', '/v1/schedule-rules', body=create_body(), scopes={'schedule.write'})
        self.assertEqual(status, 200)
        status, body = self.call(None, 'POST', '/v1/schedule-rules', body=dict(create_body('s1'),
                    operationId='11111111-1111-4111-8111-111111111111'), scopes={'schedule.write'})
        self.assertEqual(status, 409)
        self.assertEqual(body['code'], 'RULE_EXISTS')
        bad = create_body('s0')
        bad['confirmed'] = False
        status, body = self.call(None, 'POST', '/v1/schedule-rules', body=bad, scopes={'schedule.write'})
        self.assertEqual(status, 400)
        status, body = self.call(None, 'POST', '/v1/schedule-rules/preview', body=bad, scopes={'schedule.read'})
        self.assertEqual(status, 400)

    def test_receipt_lookup_and_operation_isolation(self):
        status, body = self.call(None, 'POST', '/v1/schedule-rules', body=create_body(), scopes={'schedule.write'})
        op = create_body()['operationId']
        status, body = self.call(None, 'GET', f'/v1/schedule-operations/{op}', scopes={'schedule.read'})
        self.assertEqual(status, 200)
        self.assertEqual(body['state'], 'committed')
        status, body = self.call(None, 'GET', '/v1/schedule-operations/22222222-2222-4222-8222-222222222222', scopes={'schedule.read'})
        self.assertEqual(status, 404)
        self.assertEqual(body['state'], 'pending_verification')

    def test_auth_failure_and_live(self):
        status, _ = self.call(None, 'GET', '/v1/schedule-rules', 'date=2026-12-24', scopes=None)
        self.assertEqual(status, 401)
        status, body = self.call(None, 'GET', '/live', scopes=None)
        self.assertEqual(status, 200)
        self.assertEqual(body['status'], 'alive')
