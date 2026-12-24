from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from farm_core.store import initialize, connect
from feed.repository import ingest
from test_job_batch import ROW, batch
from test_job_digest import URL, DAY, report

STATS = '''
SELECT r.run_id,r.seq,r.status,r.delivery_status,r.coverage_ok,r.coverage_total,
       COUNT(o.item_id) AS observed, COUNT(o.evidence) AS reported,
       COUNT(CASE WHEN v.run_id=r.run_id AND v.revision=1 THEN 1 END) AS inserted,
       COUNT(CASE WHEN v.run_id=r.run_id AND v.revision>1 THEN 1 END) AS revised
FROM feed_run r LEFT JOIN feed_observation o ON o.run_id=r.run_id
LEFT JOIN feed_revision v ON v.item_id=o.item_id AND v.revision=o.revision
WHERE r.source='jobs-v1' AND r.report_day=? GROUP BY r.run_id ORDER BY r.seq;
'''


class CountsTest(unittest.TestCase):
    def test_recompute(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            initialize(root)
            b = dict(ROW, url=URL+'?b', first_seen=DAY)
            day = '2026-12-25'
            empty = report().replace(DAY.encode(), day.encode())
            a = batch(101, [ROW,b], report(b['url']))
            for args in (a, a, batch(102, [dict(ROW, deadline='2027-03-01'),b], empty, day=day),
                         batch(103, [b,None], empty, day=day, ok=1, delivery='failed'),
                         batch(104, [ROW,b], empty, day=day, ok=0)):
                ingest(root, *args)
            with closing(connect(root)) as db:
                rows = [r[1:] for d in (DAY,day) for r in db.execute(STATS,(d,))]
                self.assertEqual(rows, [
                    (101,'complete','unknown',2,2,2,1,2,0),
                    (102,'complete','unknown',2,2,2,0,0,1),
                    (103,'partial','failed',1,2,1,0,0,0),
                    (104,'failed','unknown',0,2,0,0,0,0)])
                self.assertEqual(db.execute('SELECT count(*) FROM feed_item').fetchone(), (2,))
