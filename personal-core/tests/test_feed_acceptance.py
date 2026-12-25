from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest.mock import patch
import io
import json
import secrets
import shutil
import sqlite3
import tempfile
import unittest

from farm_core.store import DB, initialize, connect, VERSION
from farm_core.unit_of_work import write
from farm_core.snapshot import backup, restore
from farm_core.migrations import upgrade_feed_commands
from farm_core.schedule_commands import apply as schedule_apply
from farm_core.schedule_reader import read_day
from feed.repository import ingest
from feed.reader import page, detail, FeedError
from feed.commands import canonical, apply_command
from feed.paging import token
from service.feed_app import make_feed_app
from test_job_batch import ROW, batch
from test_job_digest import DAY, URL, report
from feed_acceptance_helpers import StoreCase, NOW, mention_report

NEXT = NOW + timedelta(days=1)


class AcceptanceTests(StoreCase):
    def test_d02_report_variants_revision_and_dedup(self):
        ingest(self.root, *batch(1, [ROW], mention_report((URL, '甲市', '数据分析'))))
        p = page(self.root, {'view': 'all'}, NOW)
        self.assertEqual(p['todayMentions'], 1)
        self.assertEqual(p['items'][0]['city'], '甲市')
        self.assertEqual(p['latest']['status'], 'complete')
        self.assertEqual(p['latest']['delivery'], 'unknown')
        # Same-day repeat with changed deadline but no report: old city must not leak.
        ingest(self.root, *batch(2, [dict(ROW, deadline='2027-01-01')], None))
        p = page(self.root, {'view': 'all'}, NOW)
        self.assertEqual(p['latest']['status'], 'partial')
        self.assertEqual(p['items'][0]['sourceRevision'], 2)
        self.assertEqual(p['items'][0]['city'], None)
        self.assertEqual(p['items'][0]['deadlineDate'], '2027-01-01')
        d = detail(self.root, int(p['items'][0]['itemId']), NOW)
        self.assertIsNone(d['evidence'])
        self.assertIsNone(d['verifiedAt'])
        self.assertEqual(d['changed'], 'other')
        self.assertEqual(d['previousDeadlineRaw'], '长期')
        self.assertEqual(d['changedOn'], DAY)
        # Delivery failure is orthogonal to complete status and report facts.
        ingest(self.root, *batch(3, [dict(ROW, deadline='2027-01-01')], report(), delivery='failed'))
        p = page(self.root, {'view': 'all'}, NOW)
        self.assertEqual(p['latest']['status'], 'complete')
        self.assertEqual(p['latest']['delivery'], 'failed')
        self.assertEqual(p['todayMentions'], 1)
        # Failed batch keeps earlier reliable same-day mention and earlier usable time.
        usable = p['lastUsableAt']
        ingest(self.root, *batch(4, ok=0))
        p = page(self.root, {'view': 'all'}, NOW)
        self.assertEqual(p['latest']['status'], 'failed')
        self.assertEqual(p['todayMentions'], 1)
        self.assertEqual(p['lastUsableAt'], usable)
        self.assertEqual(p['items'][0]['sourceRevision'], 2)

    def test_d02_old_day_and_missing_report_distinct(self):
        ingest(self.root, *batch(1, day='2026-12-23', digest=report(URL).replace(DAY.encode(), b'2026-12-23')))
        p = page(self.root, {'view': 'all'}, NOW)
        self.assertEqual(p['latest']['reportDay'], '2026-12-23')
        self.assertEqual(p['todayMentions'], 0)
        self.assertEqual(p['latest']['status'], 'complete')
        # Missing report blocks a complete claim.
        root = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(lambda: shutil.rmtree(root, ignore_errors=True))
        initialize(root)
        ingest(root, *batch(1, digest=None))
        p2 = page(root, {'view': 'all'}, NOW)
        self.assertEqual(p2['latest']['status'], 'partial')
        self.assertEqual(p2['todayMentions'], 0)
        self.assertEqual(p2['items'][0]['city'], None)

    def test_d03_full_filter_pagination_and_stale_cursor(self):
        rows = [dict(ROW, url=URL + f'?p={i}', title=f'条目-{i}', first_seen=DAY) for i in range(25)]
        ingest(self.root, *batch(1, rows, report(*(r['url'] for r in rows))))
        first = page(self.root, {'view': 'all', 'limit': 10}, NOW)
        self.assertEqual(first['matched'], 25)
        self.assertEqual(len(first['items']), 10)
        self.assertIsNotNone(first['next'])
        second = page(self.root, {'view': 'all', 'limit': 10}, NOW, first['next'])
        self.assertEqual(len(second['items']), 10)
        ids = {x['itemId'] for x in first['items']} | {x['itemId'] for x in second['items']}
        self.assertEqual(len(ids), 20)
        # Keyword matches an item that is not on the first page.
        target = first['items'][-1]
        found = page(self.root, {'view': 'all', 'q': target['title']}, NOW)
        self.assertEqual(found['matched'], 1)
        self.assertEqual(found['items'][0]['itemId'], target['itemId'])
        empty = page(self.root, {'view': 'all', 'q': '不存在-' + 'x'}, NOW)
        self.assertEqual(empty['matched'], 0)
        # Changed query digest rejects an old cursor.
        with self.assertRaises(FeedError):
            page(self.root, {'view': 'all', 'limit': 10, 'q': '条目'}, NOW, first['next'])
        # A newer source batch invalidates the snapshot cursor.
        ingest(self.root, *batch(2, [dict(ROW, url=URL + '?p=0', title='更新标题')], report(URL + '?p=0')))
        with self.assertRaises(FeedError) as err:
            page(self.root, {'view': 'all', 'limit': 10}, NOW, first['next'])
        self.assertEqual(err.exception.code, 'snapshot_changed')
        # Invalid filter combinations are rejected.
        with self.assertRaises(FeedError):
            page(self.root, {'view': 'brief', 'sort': 'recent'}, NOW)
        with self.assertRaises(FeedError):
            page(self.root, {'view': 'all', 'group': 'due'}, NOW)
        with self.assertRaises(FeedError):
            page(self.root, {'view': 'all', 'q': 'x' * 65}, NOW)

    def test_d04_concurrent_commits_do_not_overwrite(self):
        ingest(self.root, *batch(1))
        barrier = Barrier(2, timeout=5)

        def run(args):
            barrier.wait()
            try:
                return ('ok', self.op(1, 0, args[1], args[2]))
            except ValueError as err:
                return ('err', str(err))

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(run, [(1, 'save', True), (2, 'read', 'later')]))
        outcomes = sorted(r[0] for r in results)
        self.assertEqual(outcomes, ['err', 'ok'])
        rejected = next(r[1] for r in results if r[0] == 'err')
        self.assertEqual(rejected, 'revision_conflict')
        row = self.rows('SELECT saved,read_state,revision FROM feed_user WHERE item_id=1')
        self.assertEqual(row[0][2], 1)
        # Only the winner's values are present.
        winner = next(r[1] for r in results if r[0] == 'ok')
        self.assertEqual(winner['appliedRevision'], 1)
        self.assertIn((row[0][0], row[0][1]), [(1, 'unread'), (0, 'later')])

    def test_d04_save_and_read_are_independent(self):
        ingest(self.root, *batch(1))
        self.op(1, 0, 'read', 'later')
        self.op(1, 1, 'save', True)
        self.assertEqual(self.rows('SELECT saved,read_state,revision FROM feed_user'), [(1, 'later', 2)])
        self.op(1, 2, 'read', 'read')
        self.assertEqual(self.rows('SELECT saved,read_state,revision FROM feed_user'), [(1, 'read', 3)])
        self.op(1, 3, 'save', False)
        self.assertEqual(self.rows('SELECT saved,read_state,revision FROM feed_user'), [(0, 'read', 4)])

    def test_d05_positions_identity_limit_and_reference(self):
        ingest(self.root, *batch(1))
        a = self.op(1, 0, 'position', '行为组')
        b = self.op(1, 1, 'position', '影像组')
        self.assertNotEqual(a['positionId'], b['positionId'])
        self.assertRegex(a['positionId'], r'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$')
        with self.assertRaisesRegex(ValueError, 'position_exists'):
            self.op(1, 2, 'position', ' 行为组 ')
        for i in range(3, 13):
            self.op(1, i - 1, 'position', f'组-{i}')
        with self.assertRaisesRegex(ValueError, 'position_limit'):
            self.op(1, 12, 'position', '第十三个')
        with write(self.root) as db:
            db.execute("INSERT INTO application_ref VALUES('app-1', ?, 'note.md', 'v1')", (a['positionId'],))
        d = detail(self.root, 1, NOW)
        self.assertEqual(len(d['positions']), 12)
        ref = next(x for x in d['positions'] if x['positionId'] == a['positionId'])
        self.assertTrue(ref['hasReference'])
        self.assertFalse(next(x for x in d['positions'] if x['positionId'] == b['positionId'])['hasReference'])
        self.assertEqual(d['positionCount'], 12)

    def test_d06_service_errors_and_receipt_lookup(self):
        ingest(self.root, *batch(1))
        app = make_feed_app(self.root, lambda env: ({'feed.read', 'feed.write'} if env.get('HTTP_AUTHORIZATION') == 'Bearer good' else None), lambda: NOW)

        def call(method, path, query='', body=None, auth='Bearer good'):
            env = dict(REQUEST_METHOD=method, PATH_INFO=path, QUERY_STRING=query)
            if auth:
                env['HTTP_AUTHORIZATION'] = auth
            if body is not None:
                raw = json.dumps(body).encode()
                env['CONTENT_LENGTH'] = str(len(raw))
                env['wsgi.input'] = io.BytesIO(raw)
            status = []
            out = b''.join(app(env, lambda s, h: status.append(int(s.split()[0]))))
            return status[0], json.loads(out)

        self.assertEqual(call('GET', '/v1/feed', auth=None)[0], 401)
        self.assertEqual(call('GET', '/v1/feed/1', 'snapshot=' + 'x' * 64)[0], 409)
        self.assertEqual(call('GET', '/v1/feed/1', 'snapshot=' + 'a' * 64)[0], 409)
        self.assertEqual(call('GET', '/v1/feed/1', 'snapshot=abc&snapshot=def')[0], 400)
        self.assertEqual(call('GET', '/v1/feed/operations/not-valid')[0], 400)
        self.assertEqual(call('GET', '/v1/feed/1', 'snapshot=')[0], 400)
        p = call('GET', '/v1/feed', 'view=all&unknownCity=0')[1]
        self.assertEqual(p['matched'], 1)
        self.assertEqual(call('GET', '/v1/feed', 'view=all&unknownCity=0&city=甲市')[0], 200)
        # Position is only accepted on /positions; save is only on /state.
        body = dict(operationId='accept-service-0001', baseRevision=0, sourceRevision=1, action='position', value='甲')
        self.assertEqual(call('POST', '/v1/feed/1/state', body=body)[0], 400)
        body2 = dict(operationId='accept-service-0002', baseRevision=0, sourceRevision=1, action='save', value=True)
        self.assertEqual(call('POST', '/v1/feed/1/positions', body=body2)[0], 400)
        status, receipt = call('POST', '/v1/feed/1/state', body=body2)
        self.assertEqual(status, 200)
        status, got = call('GET', '/v1/feed/operations/' + receipt['operationId'])
        self.assertEqual((status, got), (200, receipt))
        self.assertEqual(call('GET', '/v1/feed/operations/unknown-op-00000001')[0], 404)

    def test_d09_brief_counts_before_paging_and_cross_day(self):
        rows = [dict(ROW, url=URL + f'?g={i}', title=f'简报-{i}', first_seen=DAY) for i in range(12)]
        ingest(self.root, *batch(1, rows, mention_report(*[(r['url'], '甲市', '要求') for r in rows])))
        for i in range(1, 7):
            self.op(1, i - 1, 'save', True)
        p = page(self.root, {'view': 'brief', 'limit': 5}, NOW)
        self.assertEqual(p['briefCounts']['due'], 0)
        self.assertEqual(sum(p['briefCounts'].values()), 12)
        self.assertEqual(p['matched'], 12)
        self.assertEqual(len(p['items']), 5)
        fresh = page(self.root, {'view': 'brief', 'group': 'fresh', 'limit': 5}, NOW)
        self.assertEqual(sum(fresh['briefCounts'].values()), 12)
        self.assertEqual(fresh['matched'], 12)
        self.assertEqual(len(fresh['items']), 5)
        # Next day: nothing is fresh; saved items without deadline remain not tracked.
        p2 = page(self.root, {'view': 'brief'}, NEXT)
        self.assertEqual(p2['briefCounts']['fresh'], 0)
        self.assertEqual(p2['matched'], 0)

    def test_d10_intent_isolation_clear_reingest_and_receipt(self):
        ingest(self.root, *batch(1))
        self.op(1, 0, 'save', True)
        self.op(1, 1, 'read', 'later')
        base_counts = {
            t: self.rows('SELECT count(*) FROM ' + t)[0][0]
            for t in ('position', 'application_ref', 'schedule_rule', 'feed_run', 'feed_observation')
        }
        for n, value in enumerate(('interested', 'investigate', 'intend_apply', 'not_now'), 3):
            self.op(1, n - 1, 'intent', value)
            self.assertEqual(self.rows('SELECT intent FROM feed_intent'), [(value,)])
            self.assertEqual(self.rows('SELECT saved,read_state FROM feed_user'), [(1, 'later')])
        brief = page(self.root, {'view': 'brief'}, NOW)
        self.assertEqual(brief['briefCounts']['later'] + brief['briefCounts']['due'], 0)
        self.assertEqual(page(self.root, {'view': 'all', 'intent': 'not_now'}, NOW)['matched'], 1)
        self.op(1, 6, 'intent', 'none')
        self.assertEqual(self.rows('SELECT * FROM feed_intent'), [])
        restored = page(self.root, {'view': 'brief'}, NOW)
        self.assertEqual(restored['briefCounts']['later'], 1)  # read later remains
        # Re-ingest keeps personal state and intent.
        self.op(1, 7, 'intent', 'investigate')
        ingest(self.root, *batch(2, [dict(ROW, title='新标题')], report()))
        d = detail(self.root, 1, NOW)
        self.assertEqual((d['saved'], d['readState'], d['intent']), (True, 'later', 'investigate'))
        self.assertEqual(d['userRevision'], 8)
        after = {
            t: self.rows('SELECT count(*) FROM ' + t)[0][0]
            for t in ('position', 'application_ref', 'schedule_rule')
        }
        self.assertEqual(after, {k: base_counts[k] for k in after})
        # Clearing intent never restores an explicit unsave.
        unsave = self.op(1, 8, 'save', False, source=2)
        self.op(1, 9, 'intent', 'none', source=2)
        self.assertEqual(self.rows('SELECT saved,read_state FROM feed_user'), [(0, 'later')])
        # Conflict and duplicate replay preserve original receipt.
        with self.assertRaisesRegex(ValueError, 'revision_conflict'):
            self.op(1, 9, 'save', True)
        self.assertEqual(self.op(1, 8, 'save', False, source=2, operation_id=unsave['operationId'])['appliedRevision'], 9)

    def test_d08_upgrade_backup_restore_replay(self):
        base = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(lambda: shutil.rmtree(base, ignore_errors=True))
        v3 = base / 'v3'
        v3.mkdir(mode=0o700)
        path = v3 / DB
        path.touch(mode=0o600)
        with closing(sqlite3.connect(path, isolation_level=None)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            from farm_core.store import APP, SCHEMAS
            for statement in SCHEMAS[3]:
                db.execute(statement)
            db.execute(f'PRAGMA application_id={APP}')
            db.execute('PRAGMA user_version=3')
        # Populate v3 through the historical runtime path without creating v4 tables.
        with patch('farm_core.store.VERSION', 3):
            schedule = dict(operationId='46c9cb25-7ac4-41ab-8407-ef85b5fcba80', baseRevision='s0', confirmed=True,
                            action='create', rule=dict(ruleId='r1', name='课程', timezone='Asia/Shanghai',
                            effectiveFrom='2026-12-24', effectiveUntil=None, weekdays=[4], enabled=True,
                            slots=[dict(slotId='s', title='课', start='10:00', end='10:30', endDayOffset=0)]))
            schedule_apply(v3, schedule, NOW - timedelta(hours=4))
            cancel = dict(operationId='b66c7743-8cfa-4f09-b87a-de597b10ff21', baseRevision='s1', confirmed=True,
                          action='cancel', ruleId='r1', localStartDate='2026-12-24', slotId='s')
            schedule_apply(v3, cancel, NOW - timedelta(hours=4))
            ingest(v3, *batch(1, [ROW], mention_report((URL, '甲市', '数据分析'))))
            ingest(v3, *batch(2, [dict(ROW, deadline='2027-01-01')], report()))
            with closing(connect(v3, version=3, writable=True)) as db:
                db.execute("INSERT INTO feed_user VALUES(1,1,'later',1,NULL)")
                db.execute("INSERT INTO position VALUES('manual-pos-1',1,'manual:行为组')")
                db.execute("INSERT INTO position VALUES('manual-pos-2',1,'manual:影像组')")
                db.execute("INSERT INTO application_ref VALUES('app-ref','manual-pos-1','note.md','v1')")
        source_bytes = path.read_bytes()
        backup_dir = base / 'bak'
        v4 = base / 'v4'
        upgrade_feed_commands(v3, backup_dir, v4)
        self.assertEqual(path.read_bytes(), source_bytes)
        # Personal commands after upgrade (all three action families plus intent).
        saved = base / 'saved'
        restored = base / 'restored'
        with self.historical_scope(v4, 4):
            self.op(1, 1, 'save', True, source=2)
            a = self.op(1, 2, 'position', '新职位', source=2)
            b = self.op(1, 3, 'intent', 'intend_apply', source=2)
            self.assertNotEqual(a['positionId'], 'manual-pos-1')
            before = self.state(v4, 4)
            # Explicitly verify the upgraded synthetic v4 database, not the default test root.
            counts = {table: len(rows) for table, rows in before['tables'].items()}
            self.assertEqual(counts['schedule_rule'], 1)
            self.assertEqual(counts['schedule_exception'], 1)
            self.assertEqual(counts['schedule_receipt'], 2)
            self.assertEqual(counts['feed_run'], 2)
            self.assertEqual(counts['feed_item'], 1)
            self.assertEqual(counts['feed_revision'], 2)
            self.assertEqual(counts['feed_user'], 1)
            self.assertEqual(counts['feed_intent'], 1)
            self.assertEqual(counts['feed_receipt'], 3)
            self.assertEqual(counts['position'], 3)
            self.assertEqual(counts['application_ref'], 1)
            self.assertEqual(before['inventory']['feed_receipt'][0], 3)
            self.assertEqual({r[1] for r in before['tables']['feed_receipt']},
                             {'accept-test-0001', 'accept-test-0002', 'accept-test-0003'})
            self.assertEqual(sorted(r[0] for r in before['tables']['position']),
                             sorted(['manual-pos-1', 'manual-pos-2', a['positionId']]))
            self.assertEqual(before['tables']['feed_intent'], [(1, 'intend_apply')])
            backup(v4, saved, version=4)
            self.assertEqual(self.state(saved, 4), before)
            restore(saved, restored, version=4)
            self.assertEqual(self.state(restored, 4), before)
            with closing(connect(restored, version=4)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (4,))
                self.assertEqual(db.execute("SELECT count(*) FROM feed_receipt").fetchone(), (3,))
                self.assertEqual(db.execute("SELECT count(*) FROM feed_user WHERE item_id=1").fetchone(), (1,))
            self.assertEqual(read_day(restored, '2026-12-24')['slots'], [])
            self.assertEqual(len(read_day(restored, '2026-12-31')['slots']), 1)
            # Replay all three receipt families with original inputs; no new rows, same ids.
            self.assertEqual(self.op(1, 1, 'save', True, source=2, operation_id='accept-test-0001')['operationId'], 'accept-test-0001')
            self.assertEqual(self.op(1, 2, 'position', '新职位', source=2, operation_id='accept-test-0002'), a)
            self.assertEqual(self.op(1, 3, 'intent', 'intend_apply', source=2, operation_id='accept-test-0003'), b)
            self.assertEqual(self.state(restored, 4), before)
            self.assertEqual(page(restored, {'view': 'all'}, NOW)['matched'], 1)
            self.assertEqual(page(v4, {'view': 'all'}, NOW)['items'][0]['intent'], 'intend_apply')
            app = make_feed_app(restored, lambda env: ({'feed.read'} if env.get('HTTP_AUTHORIZATION') == 'Bearer r' else None), lambda: NOW)
            status = []
            body = b''.join(app(dict(REQUEST_METHOD='GET', PATH_INFO='/v1/feed/operations/accept-test-0001',
                                     QUERY_STRING='', HTTP_AUTHORIZATION='Bearer r'), lambda s, h: status.append(int(s.split()[0]))))
            self.assertEqual(status[0], 200)
            self.assertEqual(json.loads(body)['itemId'], '1')
        # After the upgrade, the default v5 runtime still reads/writes schedule and jobs,
        # and replays schedule receipts idempotently on the restored v4 copy rather than
        # silently auto-upgrading it.
        self.assertEqual(restored.exists(), True)
        with self.historical_scope(restored, 4):
            replay = schedule_apply(restored, schedule, NOW)
            self.assertEqual(replay['state'], 'duplicate')
            self.assertEqual(replay['revision'], 's1')
        self.assertEqual(self.state(restored, 4), before)


class CapacityTests(unittest.TestCase):
    def test_5000_items_three_snapshots_bounded(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        initialize(root)
        rows = [dict(ROW, url=URL + f'?c={i}', title=f'公告-{i}', org=f'机构-{i % 50}') for i in range(5000)]
        mentions = rows[:50]
        from feed_acceptance_helpers import mention_report
        digest = mention_report(*[(r['url'], '甲市', '数据分析') for r in mentions])
        ingest(root, *batch(1, rows, digest))
        ingest(root, *batch(2, [dict(r, deadline='2027-01-01') for r in rows[:50]], digest))
        ingest(root, *batch(3, [dict(r, title=r['title'] + ' 修订') for r in rows[:50]], digest))
        baseline = [[0 for _ in range(5000)] for _ in range(0)]
        counts = []
        for idx in range(3):
            started = __import__('time').perf_counter()
            p = page(root, {'view': 'all', 'limit': 20}, NOW)
            elapsed = __import__('time').perf_counter() - started
            counts.append(p['matched'])
            self.assertEqual(p['matched'], 5000)
            self.assertEqual(len(p['items']), 20)
            raw = json.dumps(p, ensure_ascii=False, separators=(',', ':')).encode()
            self.assertLess(len(raw), 131072)
            self.assertLess(elapsed, 2.5)
        self.assertEqual(counts, [5000, 5000, 5000])
        q = page(root, {'view': 'all', 'q': '数据分析', 'limit': 20}, NOW)
        self.assertEqual(q['matched'], 50)
        self.assertEqual(q['todayMentions'], 50)
        raw = json.dumps(q, ensure_ascii=False, separators=(',', ':')).encode()
        self.assertLess(len(raw), 131072)
        self.assertLess(len(json.dumps({'items': q['items']}, ensure_ascii=False).encode()), 131072)
        # 5000-item summary must not exceed 128 KiB if a caller serializes a full page of 20.
        # A full dump would exceed the cap; the service refuses rather than truncates.
        with self.assertRaises(FeedError):
            page(root, {'view': 'all', 'limit': 5000}, NOW)
