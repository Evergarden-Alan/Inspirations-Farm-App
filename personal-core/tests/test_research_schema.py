import sqlite3
import unittest

from farm_core.store import APP, SCHEMAS, StoreError, verify_version

RS_TABLES = {
    'rs_work', 'rs_key', 'rs_run', 'rs_version', 'rs_seen', 'rs_relation',
    'rs_object', 'rs_pref', 'rs_issue', 'rs_card', 'rs_library', 'rs_read',
    'rs_link', 'rs_receipt', 'rs_outbox',
}


class ResearchSchemaTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:', isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.execute('PRAGMA foreign_keys=ON')
        for statement in SCHEMAS[4]:
            self.db.execute(statement)
        self.db.execute(f'PRAGMA application_id={APP}')
        self.db.execute('PRAGMA user_version=4')
        self.db.execute('BEGIN IMMEDIATE')
        from farm_core.research_schema import apply_v5
        apply_v5(self.db)
        self.db.execute('COMMIT')

    def bad(self, sql, args=()):
        try:
            self.db.execute(sql, args)
        except sqlite3.IntegrityError:
            return
        raise AssertionError(f'expected IntegrityError: {sql}')

    def test_v5_tables_and_verify(self):
        from farm_core.research_schema import V5
        self.assertGreaterEqual(len(V5), 15)
        self.assertIn(5, SCHEMAS)
        verify_version(self.db, 5)
        names = {r[0] for r in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'rs_*'")}
        self.assertEqual(names, RS_TABLES)
        tables = {r[0] for r in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        self.assertEqual(len(tables), 30)
        self.assertEqual(self.db.execute('PRAGMA user_version').fetchone(), (5,))
        self.assertEqual(self.db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_constraints_reject_bad_rows(self):
        self.db.execute("INSERT INTO rs_work VALUES('w','paper','2026-12-25T00:00:00Z')")
        self.db.execute("INSERT INTO rs_version VALUES('v','w','arxiv:2612.00001v1',1,'abstract','active','{}','d1')")
        self.db.execute("INSERT INTO rs_version VALUES('v2','w','arxiv:2612.00001v2',2,'abstract','active','{}','d2')")
        self.db.execute("INSERT INTO rs_issue VALUES('i','2026-12-25',1,NULL,'t','{}')")
        self.db.execute("INSERT INTO rs_card VALUES('i','w','v',0,'direct','deep','{}')")
        self.db.execute("INSERT INTO rs_read VALUES('v',3,1,0,0,'[]','t')")
        self.bad("INSERT INTO rs_card VALUES('i2','w','v',0,'direct','deep','{}')")  # missing issue FK
        self.db.execute("INSERT INTO rs_issue VALUES('i2','2026-12-25',2,NULL,'t','{}')")
        self.bad("INSERT INTO rs_card VALUES('i','w','v',0,'direct','deep','{}')")  # duplicate (iid,wid) / pos
        self.bad("UPDATE rs_card SET wid='missing'")  # composite FK (wid,vid)
        self.bad("INSERT INTO rs_card VALUES('i2','w','v2',1,'other','deep','{}')")  # bad reason
        self.bad("UPDATE rs_read SET stage=7")  # stage range
        self.bad("UPDATE rs_read SET stage=6,finished=1")  # finished without original
        self.bad("INSERT INTO rs_run VALUES('r','s','q','t','t','partial','new','hash','{}')")  # partial claims watermark
        self.bad("INSERT INTO rs_run VALUES('r','s','q','t','t','bogus',NULL,'hash','{}')")  # status check
        self.bad("INSERT INTO rs_link VALUES('v','missing')")  # FK oid
        self.bad("INSERT INTO rs_key VALUES('bogus','x','w')")  # namespace check
        self.bad("INSERT INTO rs_relation VALUES('v','v','preprintOf','b')")  # src=dst
        self.bad("INSERT INTO rs_relation VALUES('v','v2','bogus','b')")  # kind check
        self.bad("INSERT INTO rs_version VALUES('v3','w','arxiv:2612.00001v1',1,'abstract','active','{}','d3')")  # unique(wid,edition,revision)
        self.db.execute("INSERT INTO rs_work VALUES('w2','paper','2026-12-25T00:00:00Z')")
        self.db.execute("INSERT INTO rs_version VALUES('v4','w2','arxiv:2612.00009v1',1,'abstract','active','{}','d4')")
        self.db.execute("INSERT INTO rs_card VALUES('i2','w','v',0,'direct','deep','{}')")  # allowed
        self.bad("INSERT INTO rs_card VALUES('i2','w2','v4',0,'direct','deep','{}')")  # UNIQUE(iid,pos)

    def test_duplicate_keys_and_commit_state(self):
        from farm_core.research_schema import apply_v5
        other = sqlite3.connect(':memory:', isolation_level=None)
        try:
            other.execute('PRAGMA foreign_keys=ON')
            for statement in SCHEMAS[4]:
                other.execute(statement)
            other.execute(f'PRAGMA application_id={APP}')
            other.execute('PRAGMA user_version=4')
            other.execute('BEGIN IMMEDIATE')
            apply_v5(other)
            with self.assertRaises(sqlite3.IntegrityError):
                other.execute("INSERT INTO rs_work VALUES('w','paper','t'),('w','paper','t')")
            other.execute('ROLLBACK')
            self.assertEqual(other.execute('PRAGMA user_version').fetchone(), (4,))
            self.assertEqual([r[0] for r in other.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'rs_*'")], [])
            with self.assertRaises(ValueError):
                apply_v5(other)  # no transaction
            other.execute('BEGIN')
            other.execute('PRAGMA user_version=4')
            for statement in SCHEMAS[4]:
                pass
        finally:
            other.close()

    def test_failed_mid_ddl_rolls_back_to_v4(self):
        other = sqlite3.connect(':memory:', isolation_level=None)
        try:
            other.execute('PRAGMA foreign_keys=ON')
            for statement in SCHEMAS[4]:
                other.execute(statement)
            other.execute(f'PRAGMA application_id={APP}')
            other.execute('PRAGMA user_version=4')
            other.execute('BEGIN IMMEDIATE')
            from farm_core import research_schema
            with self.assertRaises(sqlite3.Error):
                for statement in research_schema.V5 + ('CREATE TABLE broken(',):
                    other.execute(statement)
            other.execute('ROLLBACK')
            self.assertEqual(other.execute('PRAGMA user_version').fetchone(), (4,))
            verify_version(other, 4)
        finally:
            other.close()

    def test_apply_requires_v4_and_transaction(self):
        from farm_core.research_schema import apply_v5
        plain = sqlite3.connect(':memory:', isolation_level=None)
        try:
            with self.assertRaises(ValueError):
                apply_v5(plain)
            plain.execute('BEGIN')
            with self.assertRaises(ValueError):
                apply_v5(plain)
        finally:
            plain.close()


if __name__ == '__main__':
    unittest.main()
