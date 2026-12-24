from contextlib import closing
import sqlite3
import unittest
from farm_core.feed_schema import V3, apply_v3


class SchemaTest(unittest.TestCase):
    def test_boundary_and_rollback(self):
        with closing(sqlite3.connect(':memory:', isolation_level=None)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA user_version=2')
            with self.assertRaises(ValueError):
                apply_v3(db)
            db.execute(V3[2])  # 仅用于触发第三条失败
            db.execute('BEGIN IMMEDIATE')
            with self.assertRaises(sqlite3.OperationalError):
                apply_v3(db)
            db.execute('ROLLBACK')
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
            self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall(), [('feed_revision',)])

    def test_head_must_exist(self):
        with closing(sqlite3.connect(':memory:', isolation_level=None)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA user_version=2')
            db.execute('BEGIN IMMEDIATE')
            apply_v3(db)
            db.execute("INSERT INTO feed_item(kind,source_key,source_url,revision) VALUES('job','u','u',1)")
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute('COMMIT')
            db.execute('ROLLBACK')
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
