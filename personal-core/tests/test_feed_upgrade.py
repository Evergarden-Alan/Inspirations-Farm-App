import sqlite3, tempfile, unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from farm_core.feed_schema import inventory
from farm_core.store import APP, DB, SCHEMAS, connect, StoreError, initialize
from farm_core.unit_of_work import write
from farm_core.migrations import upgrade_feed_commands, upgrade_jobs, upgrade
from farm_core.snapshot import backup, restore
from feed.repository import ingest
from feed.commands import apply_command, canonical
from feed.reader import page, detail
from test_job_batch import batch, ROW
from test_job_digest import DAY, URL, report

NOW = __import__('datetime').datetime(2026, 12, 24, 12, 0, tzinfo=__import__('datetime').timezone(__import__('datetime').timedelta(hours=8)))

class FeedUpgrade(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve()

    def test_v3_to_v4_preserves_everything_and_replays(self):
        v3 = self.base / 'v3'; v3.mkdir(mode=0o700)
        path = v3 / DB; path.touch(mode=0o600)
        with closing(sqlite3.connect(path, isolation_level=None)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            for s in SCHEMAS[3]: db.execute(s)
            db.execute(f'PRAGMA application_id={APP}')
            db.execute('PRAGMA user_version=3')
            db.execute("UPDATE schedule_state SET rev=1")
            db.execute("INSERT INTO schedule_rule VALUES('r',1,'2026-12-01',?)", ('{"ruleId":"r","effectiveFrom":"2026-12-01"}',))
            db.execute("INSERT INTO schedule_exception VALUES('r','2026-12-24','am','cancel',NULL,1)")
            db.execute("INSERT INTO schedule_receipt VALUES('op123','d',1,'r','create','2026-11-30T00:00:00Z')")
            db.commit()
            before3 = inventory(db, 3)
        # Round-2 contract: an existing backup directory is rejected, never deleted.
        existing = self.base / 'b3'; existing.mkdir(mode=0o700)
        with self.assertRaises((FileExistsError, StoreError)):
            upgrade_feed_commands(v3, existing, self.base / 'v4x')
        self.assertTrue(existing.exists())
        b3 = self.base / 'b3-new'
        v4 = self.base / 'v4'
        upgrade_feed_commands(v3, b3, v4)
        with closing(connect(v4, version=4)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (4,))
            self.assertEqual(inventory(db, 3), before3)
            self.assertEqual(db.execute('SELECT count(*) FROM feed_receipt').fetchone(), (0,))
        with self.assertRaises((FileExistsError, StoreError)):
            upgrade_feed_commands(v3, self.base/'b4', v4)
        with self.assertRaises((FileExistsError, StoreError)):
            upgrade_feed_commands(self.base/'missing', self.base/'b5', self.base/'v4b')
