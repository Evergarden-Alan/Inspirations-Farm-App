from contextlib import closing
from pathlib import Path
import sqlite3, tempfile, unittest
from farm_core.store import initialize, connect, StoreError, DB, VERSION, SCHEMAS

class StoreTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_read_does_not_create(self):
        with self.assertRaises(StoreError):
            connect(self.root)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_init_twice_and_read_only(self):
        initialize(self.root)
        initialize(self.root)
        with closing(connect(self.root)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (VERSION,))
            self.assertEqual(db.execute('PRAGMA foreign_keys').fetchone(), (1,))
            self.assertEqual(db.execute('SELECT * FROM core_meta').fetchall(), [('format','farm-core')])
            with self.assertRaises(sqlite3.OperationalError):
                db.execute('DELETE FROM core_meta')

    def test_unknown_store_is_not_adopted(self):
        path = self.root / DB
        path.touch(mode=0o600)
        with closing(sqlite3.connect(path)) as db:
            db.execute('CREATE TABLE unrelated (id INTEGER)')
        before = path.read_bytes()
        with self.assertRaises(StoreError):
            initialize(self.root)
        self.assertEqual(before, path.read_bytes())

    def test_refuse_newer_or_incomplete(self):
        initialize(self.root)
        with closing(sqlite3.connect(self.root / DB)) as db:
            db.execute(f'PRAGMA user_version={VERSION + 1}')
            with self.assertRaises(StoreError):
                initialize(self.root)
            db.execute(f'PRAGMA user_version={VERSION}')
            db.execute('DROP TABLE core_meta')
        with self.assertRaises(StoreError):
            connect(self.root)

    def test_paths(self):
        alias = self.root / 'alias'
        alias.symlink_to(self.root, target_is_directory=True)
        for place in (Path('.'), alias, self.root / 'missing'):
            with self.assertRaises(StoreError):
                initialize(place)
        alias.unlink()
        (self.root / '.git').mkdir()
        (self.root / '.git' / 'HEAD').touch()
        with self.assertRaises(StoreError):
            initialize(self.root)
        self.assertFalse((self.root / DB).exists())


class StructureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_same_name_wrong_index_and_constraint_rejected(self):
        initialize(self.root)
        path = self.root / DB
        with closing(sqlite3.connect(path)) as db:
            db.execute('DROP INDEX report_history')
            db.execute('CREATE INDEX report_history ON feed_observation(run_id)')
        with self.assertRaises(StoreError):
            connect(self.root)
        # rebuild fresh, then replace a table with same name but weaker constraint
        root2 = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(lambda: __import__('shutil').rmtree(root2, ignore_errors=True))
        initialize(root2)
        with closing(sqlite3.connect(root2 / DB)) as db:
            db.execute('PRAGMA foreign_keys=OFF')
            db.execute('ALTER TABLE feed_issue RENAME TO old_feed_issue')
            db.execute('CREATE TABLE feed_issue (run_id TEXT, part TEXT, line INTEGER, code TEXT)')
            db.execute('DROP TABLE old_feed_issue')
        with self.assertRaises(StoreError):
            connect(root2)

    def test_v3_backup_check_compares_content(self):
        root = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(lambda: __import__('shutil').rmtree(root, ignore_errors=True))
        initialize(root)
        from farm_core.snapshot import _check
        with closing(connect(root)) as db:
            first = _check(db, VERSION)
        with closing(connect(root)) as db:
            db.execute('PRAGMA foreign_keys=ON')
        root2 = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(lambda: __import__('shutil').rmtree(root2, ignore_errors=True))
        initialize(root2)
        with closing(connect(root2, writable=True)) as db:
            db.execute("UPDATE schedule_state SET rev=1")
            db.commit()
        with closing(connect(root2)) as db:
            second = _check(db, VERSION)
        self.assertNotEqual(first, second)
