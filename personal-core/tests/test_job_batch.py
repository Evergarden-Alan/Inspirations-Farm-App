from dataclasses import replace
import unittest
from feed.batch import Seal, encode, prepare, sha
from test_job_digest import DAY, URL, report

ROW = dict(url=URL, title='示例公告', org='甲校', first_seen='2026-12-20', deadline='长期')


def batch(n, rows=(ROW,), digest=report(URL), **kw):
    data = encode(dict(items=rows)).encode()
    seal = Seal('job-'+str(n), n, DAY, 2, 2, 'unknown', sha(data), None if digest is None else sha(digest))
    return replace(seal, **kw), data, digest


class BatchTest(unittest.TestCase):
    def test_matrix(self):
        for args, state, count in [(batch(1, delivery='failed'), 'complete', 1),
                (batch(2, [], report()), 'complete', 0), (batch(3, [None]), 'failed', 0),
                (batch(4, [ROW, None]), 'partial', 1), (batch(5, ok=0), 'failed', 0),
                (batch(6, ok=1), 'partial', 1), (batch(7, digest=None), 'partial', 1),
                (batch(8, ok=None, total=None), 'partial', 1),
                (batch(9, [ROW, dict(ROW,title='另'),ROW]), 'failed', 0)]:
            _, items, _, _, status = prepare(*args)
            self.assertEqual((status, len(items)), (state, count))

    def test_reject(self):
        for kw in [dict(seq=True), dict(ok=None), dict(total=0), dict(day='2026-02-30'),
                   dict(ledger_hash='wrong'), dict(report_hash=None), dict(run_id='')]:
            with self.assertRaises(ValueError):
                prepare(*batch(1, **kw))
        seal, _, digest = batch(1)
        for raw in [b'{}', b'{"items":[],"items":[]}', b'\xff', b'x'*(4*1024*1024+1)]:
            with self.assertRaises(ValueError):
                prepare(replace(seal, ledger_hash=sha(raw)), raw, digest)
