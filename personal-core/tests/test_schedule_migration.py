import hashlib, sqlite3, tempfile, unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from farm_core.store import APP, DB, SCHEMAS, StoreError, connect, initialize, verify_version
from farm_core.snapshot import backup, restore
from farm_core.migrations import upgrade

def make_v1(root: Path):
    root.mkdir(mode=0o700)
    path = root / DB
    path.touch(mode=0o600)
    with closing(sqlite3.connect(path)) as db:
        for statement in SCHEMAS[1]:
            db.execute(statement)
        db.execute(f'PRAGMA application_id={APP}')
        db.execute('PRAGMA user_version=1')
        db.commit()
    return path

def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()

class ScheduleMigration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.live = self.base / 'live'
        self.backups = self.base / 'backups'
        self.target = self.base / 'target'
        self.backups.mkdir(mode=0o700)
        make_v1(self.live)
        with closing(sqlite3.connect(self.live / DB)) as db:
            db.execute("INSERT INTO core_meta VALUES ('sentinel','keep')")
            db.commit()

    def test_upgrade_preserves_source_and_backup_and_sentinel(self):
        before = digest(self.live / DB)
        upgrade(self.live, self.backups, self.target)
        self.assertEqual(digest(self.live / DB), before)
        backup_dir = next(self.backups.iterdir())
        with closing(connect(self.live, version=1)) as db:
            self.assertEqual(db.execute("SELECT value FROM core_meta WHERE key='sentinel'").fetchone(), ('keep',))
        with closing(connect(self.target, version=2)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
            self.assertEqual(db.execute("SELECT value FROM core_meta WHERE key='sentinel'").fetchone(), ('keep',))
            self.assertEqual(db.execute('SELECT * FROM schedule_state').fetchall(), [(1, 0)])
        with closing(connect(backup_dir, version=1)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (1,))
            self.assertEqual(db.execute("SELECT value FROM core_meta WHERE key='sentinel'").fetchone(), ('keep',))

    def test_duplicate_target_and_bad_source(self):
        upgrade(self.live, self.backups, self.target)
        with self.assertRaises(FileExistsError):
            upgrade(self.live, self.backups, self.target)
        bad = self.base / 'bad'
        bad.mkdir(mode=0o700)
        with self.assertRaises(StoreError):
            upgrade(bad, self.backups, self.base / 'target-bad')

    def test_ddl_failure_rolls_back_without_partial_tables(self):
        bad_scripts = list(SCHEMAS[2][:2]) + ['CREATE TABLE broken(']
        with patch('farm_core.migrations.V2_DDL', tuple(bad_scripts) + SCHEMAS[2][3:]):
            with self.assertRaises(sqlite3.Error):
                upgrade(self.live, self.backups, self.target)
        self.assertFalse(self.target.exists())
        # next good run uses a fresh backup directory from the untouched source
        other = self.base / 'backups2'
        other.mkdir(mode=0o700)
        upgrade(self.live, other, self.target)
        with closing(connect(self.target, version=2)) as db:
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertTrue({'schedule_state', 'schedule_rule', 'schedule_exception', 'schedule_receipt'}.issubset(tables))

    def test_backup_space_failure_publishes_nothing(self):
        with patch('farm_core.snapshot.disk_usage') as usage:
            usage.return_value.free = 0
            with self.assertRaises(StoreError):
                upgrade(self.live, self.backups, self.target)
        self.assertFalse(self.target.exists())
        self.assertEqual(list(self.backups.iterdir()), [])

    def test_v2_backup_restore_checks_all_tables_and_receipts(self):
        upgrade(self.live, self.backups, self.target)
        with closing(sqlite3.connect(self.target / DB)) as db:
            db.execute("INSERT INTO schedule_rule VALUES ('r',1,'2026-12-01','{}')")
            db.execute("INSERT INTO schedule_exception VALUES ('r','2026-12-24','s','cancel',NULL,1)")
            db.execute("INSERT INTO schedule_receipt VALUES ('op','digest',1,'r','create','2026-12-24T00:00:00Z')")
            db.execute('UPDATE schedule_state SET rev=1')
            db.commit()
        saved = self.base / 'saved2'
        restored = self.base / 'restored2'
        backup(self.target, saved, version=2)
        restore(saved, restored, version=2)
        with closing(connect(restored, version=2)) as db:
            self.assertEqual(db.execute('SELECT rev FROM schedule_state').fetchone(), (1,))
            self.assertEqual(db.execute('SELECT count(*) FROM schedule_rule').fetchone(), (1,))
            self.assertEqual(db.execute('SELECT count(*) FROM schedule_exception').fetchone(), (1,))
            self.assertEqual(db.execute('SELECT count(*) FROM schedule_receipt').fetchone(), (1,))
