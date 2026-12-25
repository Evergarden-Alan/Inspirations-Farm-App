from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest
from farm_core.feed_schema import inventory
from farm_core.store import APP, DB, SCHEMAS, connect, StoreError, verify_version
from farm_core.migrations import upgrade_jobs


def make_v2(path):
    path.mkdir(mode=0o700)
    dbp = path / DB
    dbp.touch(mode=0o600)
    with closing(sqlite3.connect(dbp, isolation_level=None)) as db:
        db.execute('PRAGMA foreign_keys=ON')
        for sql in SCHEMAS[2]:
            db.execute(sql)
        db.execute(f'PRAGMA application_id={APP}')
        db.execute('PRAGMA user_version=2')
        db.execute('UPDATE schedule_state SET rev=1')
        db.execute("INSERT INTO schedule_rule VALUES('r',1,'2026-12-01',?)", ('{"ruleId":"r","effectiveFrom":"2026-12-01"}',))
        db.execute("INSERT INTO schedule_exception VALUES('r','2026-12-24','am','cancel',NULL,1)")
        db.execute("INSERT INTO schedule_receipt VALUES('op','d',1,'r','create','2026-11-30T00:00:00Z')")
        return inventory(db, 2)


class UpgradeTest(unittest.TestCase):
    def test_schedule_survives_v2_to_v3(self):
        with TemporaryDirectory() as tmp:
            parent = Path(tmp).resolve()
            old, backup, target = (parent/name for name in ('v2','bak','v3'))
            sentinels = make_v2(old)
            original = (old / DB).read_bytes()
            with self.assertRaises(StoreError):
                with closing(connect(old)):
                    pass
            upgrade_jobs(old, backup, target)
            self.assertEqual((old / DB).read_bytes(), original)
            with closing(sqlite3.connect((backup/DB).as_uri()+'?mode=ro', uri=True)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
                self.assertEqual(inventory(db, 2), sentinels)
            with closing(connect(target, version=3)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (3,))
                self.assertEqual(inventory(db, 2), sentinels)
                self.assertEqual(inventory(db, 3)['feed_run'][0], 0)
            with self.assertRaises((FileExistsError, StoreError)):
                upgrade_jobs(old, parent/'bak2', target)
