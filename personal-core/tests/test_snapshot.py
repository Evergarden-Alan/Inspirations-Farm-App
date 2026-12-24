from contextlib import closing
from pathlib import Path
from unittest.mock import patch
import sqlite3, tempfile, unittest
from farm_core.store import DB, StoreError, connect, initialize
from farm_core.unit_of_work import write
from farm_core.snapshot import backup, restore

class SnapshotTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.live = self.base / 'live'
        self.saved = self.base / 'saved'
        self.restored = self.base / 'restored'
        self.live.mkdir(mode=0o700)
        initialize(self.live)

    def test_snapshot_is_independent_and_not_overwritten(self):
        with write(self.live) as db:
            db.execute("INSERT INTO core_meta VALUES ('counter','before')")
        backup(self.live, self.saved)
        with write(self.live) as db:
            db.execute("UPDATE core_meta SET value='after' WHERE key='counter'")
        restore(self.saved, self.restored)
        with closing(connect(self.restored)) as db:
            self.assertEqual(db.execute("SELECT value FROM core_meta WHERE key='counter'").fetchone(), ('before',))
        with self.assertRaises(FileExistsError):
            backup(self.live, self.saved)
        with self.assertRaises(FileExistsError):
            restore(self.saved, self.live)
        with self.assertRaises(StoreError):
            backup(self.live, self.live / 'nested')

    def test_corrupt_input_cannot_be_published(self):
        backup(self.live, self.saved)
        (self.saved / DB).write_bytes(b'not a database')
        with self.assertRaises((sqlite3.DatabaseError, StoreError)):
            restore(self.saved, self.restored)
        self.assertFalse(self.restored.exists())

    def test_no_space_does_not_publish(self):
        with patch('farm_core.snapshot.disk_usage') as usage:
            usage.return_value.free = 0
            with self.assertRaises(StoreError):
                backup(self.live, self.saved)
        self.assertFalse(self.saved.exists())
