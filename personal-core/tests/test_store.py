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
