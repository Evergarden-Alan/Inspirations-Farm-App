from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from feed.fixture_source import read_fixture
from feed.batch import prepare
from test_job_batch import batch


class FileTest(unittest.TestCase):
    def test_sealed_pair(self):
        seal, raw, digest = batch(1)
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root/'digests').mkdir(mode=0o700)
            ledger = root/'seen_jobs.json'
            ledger.write_bytes(raw)
            with self.assertRaises(FileNotFoundError):
                read_fixture(root, seal)
            file = root/'digests'/(seal.day+'.md')
            file.write_bytes(digest)
            self.assertEqual(prepare(seal, *read_fixture(root, seal))[-1], 'complete')
            ledger.write_bytes(raw+b' ')
            with self.assertRaisesRegex(ValueError, 'unsealed_input'):
                prepare(seal, *read_fixture(root, seal))
            self.assertEqual(ledger.read_bytes(), raw+b' ')

    def test_link(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root/'alias').write_bytes(b'{}')
            (root/'seen_jobs.json').symlink_to(root/'alias')
            with self.assertRaisesRegex(ValueError, 'invalid_file'):
                read_fixture(root, batch(1)[0])
