from contextlib import closing
from pathlib import Path
import sqlite3, subprocess, sys, tempfile, unittest
from unittest.mock import patch
from farm_core.store import initialize, connect, DB
from farm_core.unit_of_work import write

class TransactionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        initialize(self.root)

    def values(self):
        with closing(connect(self.root, writable=True)) as db:
            return db.execute('SELECT * FROM core_meta ORDER BY key').fetchall()

    def test_commit_rollback_and_contention(self):
        with write(self.root) as db:
            db.execute("INSERT INTO core_meta VALUES ('fixture','ok')")
            with self.assertRaises(sqlite3.OperationalError) as busy:
                with write(self.root, timeout=0.02):
                    self.fail('second writer entered')
            self.assertIn(busy.exception.sqlite_errorcode, (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED))
        before = self.values()
        self.assertIn(('fixture','ok'), before)
        with self.assertRaises(ValueError):
            with write(self.root) as db:
                db.execute("DELETE FROM core_meta WHERE key='fixture'")
                raise ValueError('synthetic failure')
        self.assertEqual(self.values(), before)

    def test_failed_initial_migration_publishes_no_version(self):
        root = self.root / 'another'
        root.mkdir(mode=0o700)
        with patch.dict('farm_core.store.SCHEMAS', {2: ('CREATE TABLE partial(i)', 'INVALID SQL')}):
            with self.assertRaises(sqlite3.Error):
                initialize(root)
        with closing(sqlite3.connect(root / DB)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (0,))
            self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE name='partial'").fetchall(), [])

    def test_process_exit_before_commit(self):
        before = self.values()
        snippet = '''import os, sys
from pathlib import Path
from farm_core.unit_of_work import write
with write(Path(sys.argv[1])) as db:
    db.execute("INSERT INTO core_meta VALUES ('interrupted','not committed')")
    os._exit(7)
'''
        result = subprocess.run([sys.executable, '-B', '-c', snippet, str(self.root)], timeout=10)
        self.assertEqual(result.returncode, 7)
        self.assertEqual(self.values(), before)
