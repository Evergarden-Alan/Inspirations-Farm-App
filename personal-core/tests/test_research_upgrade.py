from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest

from farm_core.feed_schema import inventory
from farm_core.migrations import upgrade_feed_commands, upgrade_research
from farm_core.research_schema import RS_ORDER, RS_TABLES
from farm_core.snapshot import backup, restore
from farm_core.store import APP, DB, SCHEMAS, VERSION, StoreError, connect, initialize, verify_version


def make_v4(root):
    root.mkdir(mode=0o700)
    path = root / DB
    path.touch(mode=0o600)
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        db.execute('PRAGMA foreign_keys=ON')
        for statement in SCHEMAS[4]:
            db.execute(statement)
        db.execute(f'PRAGMA application_id={APP}')
        db.execute('PRAGMA user_version=4')
        db.execute('BEGIN')
        db.execute('UPDATE schedule_state SET rev=2')
        db.execute("INSERT INTO schedule_rule VALUES('r1',1,'2026-12-01',?)",
                   ('{"ruleId":"r1","effectiveFrom":"2026-12-01"}',))
        db.execute("INSERT INTO schedule_exception VALUES('r1','2026-12-24','am','cancel',NULL,1)")
        db.execute("INSERT INTO schedule_receipt VALUES('sched-op-1','d1',1,'r1','create','2026-11-30T00:00:00Z')")
        db.execute("INSERT INTO feed_run(run_id,source,seq,report_day,digest,ledger_hash,report_hash,imported_at,status,delivery_status,result) VALUES('job-1','jobs-v1',1,'2026-12-24','d','l',NULL,'2026-12-24T00:00:00Z','complete','unknown','{}')")
        db.execute("INSERT INTO feed_item(item_id,kind,source_key,source_url,revision) VALUES(1,'job','https://example.invalid/1','https://example.invalid/1',1)")
        db.execute("INSERT INTO feed_revision VALUES(1,1,'job-1','{}')")
        db.execute("INSERT INTO feed_observation VALUES('job-1',1,1,NULL)")
        db.execute("INSERT INTO feed_user VALUES(1,1,'later',1,NULL)")
        db.execute("INSERT INTO position VALUES('pos-1',1,'manual:甲')")
        db.execute("INSERT INTO application_ref VALUES('app-1','pos-1','note.md','v1')")
        db.execute("INSERT INTO feed_intent VALUES(1,'interested')")
        db.execute("INSERT INTO feed_receipt(operation_id,request_digest,item_id,applied_rev,result,applied_at_utc) VALUES('feed-op-1','d',1,1,'{}','2026-12-24T00:00:00Z')")
        db.execute('COMMIT')
    return path


class ResearchUpgradeTest(unittest.TestCase):
    def test_upgrade_copy_preserves_v4_and_adds_empty_rs_tables(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            live = base / 'v4'
            make_v4(live)
            original = (live / DB).read_bytes()
            backup_dir = base / 'bak'
            target = base / 'v5'
            upgrade_research(live, backup_dir, target)
            self.assertEqual((live / DB).read_bytes(), original)
            with closing(connect(target, version=5)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (5,))
                self.assertEqual(inventory(db, 4), inventory(connect_tmp(live, 4), 4))
                self.assertEqual(len([r for r in db.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]), 30)
                for table in RS_TABLES:
                    self.assertEqual(db.execute(f'SELECT count(*) FROM {table}').fetchone(), (0,))
                self.assertEqual(inventory(db, 5)['rs_work'], (0, __import__('hashlib').sha256().digest()))
            with closing(connect(backup_dir, version=4)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (4,))
                self.assertEqual(inventory(db, 4)['feed_receipt'][0], 1)
            with self.assertRaises((FileExistsError, StoreError)):
                upgrade_research(live, base / 'bak2', target)

    def test_bad_source_target_and_injected_failure(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            live = base / 'v4'
            make_v4(live)
            from farm_core import migrations
            target = base / 'v5'
            backup_dir = base / 'bak'
            original = (live / DB).read_bytes()
            # Inject failure in migration callback: target not published, source intact.
            with patch_migrate_failure():
                with self.assertRaises(RuntimeError):
                    upgrade_research(live, backup_dir, target)
            self.assertFalse(target.exists())
            self.assertEqual((live / DB).read_bytes(), original)
            # Target overwrite refused.
            (base / 'taken').mkdir(mode=0o700)
            with self.assertRaises(FileExistsError):
                upgrade_research(live, base / 'bak2', base / 'taken')
            # Non-v4 source refused.
            bad = base / 'bad'
            bad.mkdir(mode=0o700)
            with self.assertRaises(StoreError):
                upgrade_research(bad, base / 'bak3', base / 'target-bad')

    def test_v5_content_backup_restore_and_equal_length_change_detected(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            root = base / 'live'
            root.mkdir(mode=0o700)
            initialize(root)
            self.assertEqual(VERSION, 5)
            with closing(connect(root)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (5,))
            with closing(connect(root, writable=True)) as db:
                db.execute('BEGIN IMMEDIATE')
                db.execute("INSERT INTO rs_work VALUES('w1','paper','2026-12-25T00:00:00Z')")
                db.execute("INSERT INTO rs_key VALUES('doi','10.1234/abc','w1')")
                db.execute("INSERT INTO rs_run VALUES('r1','arxiv','q','t','t','ok','wm','d','{}')")
                db.execute("INSERT INTO rs_version VALUES('v1','w1','arxiv:2612.00001v1',1,'abstract','active',?,'digest1')",
                           ('{"title":"Synthetic title"}',))
                db.execute("INSERT INTO rs_seen VALUES('r1','v1')")
                db.execute("INSERT INTO rs_object VALUES('o1','question','why?',1)")
                db.execute("INSERT INTO rs_pref VALUES(1,'{\"mix\":[0,0,100]}','t')")
                db.execute("INSERT INTO rs_issue VALUES('i1','2026-12-25',1,1,'t','{}')")
                db.execute("INSERT INTO rs_card VALUES('i1','w1','v1',0,'explore','light','{}')")
                db.execute("INSERT INTO rs_library VALUES('w1',1,1,0,'deep')")
                db.execute("INSERT INTO rs_read VALUES('v1',3,1,0,0,'[{\"text\":\"我的疑问\",\"locator\":\"\"}]','t')")
                db.execute("INSERT INTO rs_link VALUES('v1','o1')")
                db.execute("INSERT INTO rs_receipt(operation_id,digest,target,rev,result_json,created) VALUES('op-r1','d','work:w1',1,'{}','t')")
                db.execute("INSERT INTO rs_outbox VALUES('i1','feishu','ready',0,NULL)")
                db.execute('COMMIT')
            before = inventory_one(root, 5)
            saved = base / 'saved'
            restored = base / 'restored'
            backup(root, saved)
            restore(saved, restored)
            self.assertEqual(inventory_one(saved, 5), before)
            self.assertEqual(inventory_one(restored, 5), before)
            with closing(connect(restored, version=5)) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM rs_card").fetchone(), (1,))
                self.assertEqual(db.execute("SELECT state FROM rs_outbox").fetchone(), ('ready',))
                self.assertEqual(db.execute("SELECT notes_json FROM rs_read").fetchone()[0],
                                 '[{"text":"我的疑问","locator":""}]')
            # Equal-length text modification must change the inventory and fail comparison.
            with closing(connect(restored, writable=True)) as db:
                db.execute('BEGIN IMMEDIATE')
                db.execute("UPDATE rs_version SET payload_json=? WHERE vid='v1'",
                           ('{"title":"Synthetic titlE"}',))
                db.execute('COMMIT')
            self.assertNotEqual(inventory_one(restored, 5), before)
            with closing(connect(restored, version=5)) as db:
                from farm_core.snapshot import _check
                modified = _check(db, 5)
            with closing(connect(saved, version=5)) as db:
                from farm_core.snapshot import _check
                original = _check(db, 5)
            self.assertNotEqual(modified, original)
            self.assertEqual(modified['rs_version'][1] != original['rs_version'][1], True)

    def test_old_schedule_feed_still_readable_after_v5_restore(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            root = base / 'live'
            root.mkdir(mode=0o700)
            initialize(root)
            from farm_core.schedule_commands import apply as schedule_apply
            from farm_core.schedule_reader import read_day
            from feed.repository import ingest
            from feed.reader import page
            from test_job_batch import ROW, batch
            from datetime import datetime, timedelta, timezone
            now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone(timedelta(hours=8)))
            rule = dict(operationId='46c9cb25-7ac4-41ab-8407-ef85b5fcba80', baseRevision='s0', confirmed=True,
                        action='create', rule=dict(ruleId='r1', name='课程', timezone='Asia/Shanghai',
                        effectiveFrom='2026-12-24', effectiveUntil=None, weekdays=[4], enabled=True,
                        slots=[dict(slotId='s', title='课', start='10:00', end='10:30', endDayOffset=0)]))
            schedule_apply(root, rule, now)
            ingest(root, *batch(1))
            saved = base / 'saved'
            restored = base / 'restored'
            backup(root, saved)
            restore(saved, restored)
            self.assertEqual(len(read_day(restored, '2026-12-31')['slots']), 1)
            self.assertEqual(page(restored, {'view': 'all'}, now)['matched'], 1)
            self.assertEqual(schedule_apply(restored, rule, now)['state'], 'duplicate')


def connect_tmp(root, version):
    from farm_core.store import connect as _connect
    return _connect(root, version=version)


def inventory_one(root, version):
    with closing(connect(root, version=version)) as db:
        return inventory(db, version)


class patch_migrate_failure:
    def __enter__(self):
        from unittest.mock import patch
        from farm_core import migrations
        original = migrations._upgrade_research_copy

        def boom(db):
            original(db)
            raise RuntimeError('injected')
        self._ctx = patch.object(migrations, '_upgrade_research_copy', boom)
        self._ctx.__enter__()

    def __exit__(self, *exc):
        return self._ctx.__exit__(*exc)


if __name__ == '__main__':
    unittest.main()
