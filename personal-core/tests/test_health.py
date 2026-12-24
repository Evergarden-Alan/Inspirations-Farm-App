import sqlite3, tempfile, unittest
from contextlib import closing
from pathlib import Path
from farm_core.store import initialize, DB, VERSION
from farm_core.health import readiness

class Health(unittest.TestCase):
    def test_never_creates_or_repairs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            self.assertEqual(readiness(root)[0],503)
            self.assertEqual(list(root.iterdir()),[])
            initialize(root)
            file=root/DB
            before=file.read_bytes()
            self.assertEqual(readiness(root),(200,{'status':'ready','schema':VERSION}))
            self.assertEqual(file.read_bytes(),before)
            file.write_bytes(b'broken')
            self.assertEqual(readiness(root)[0],503)
            self.assertEqual(file.read_bytes(),b'broken')

    def test_newer_version_and_wrong_application(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            with closing(sqlite3.connect(root / DB)) as db:
                db.execute(f'PRAGMA user_version={VERSION + 1}')
            self.assertEqual(readiness(root),(503,{'status':'unavailable'}))
            with closing(sqlite3.connect(root / DB)) as db:
                db.execute(f'PRAGMA user_version={VERSION}')
                db.execute('PRAGMA application_id=0')
            self.assertEqual(readiness(root),(503,{'status':'unavailable'}))

    def test_lock_contention_is_bounded_and_recovers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            blocker = sqlite3.connect(root / DB, isolation_level=None, timeout=0)
            try:
                blocker.execute('BEGIN EXCLUSIVE')
                import time
                started = time.monotonic()
                self.assertEqual(readiness(root)[0], 503)
                self.assertLess(time.monotonic() - started, 1.0)
            finally:
                blocker.execute('ROLLBACK')
                blocker.close()
            self.assertEqual(readiness(root)[0], 200)
