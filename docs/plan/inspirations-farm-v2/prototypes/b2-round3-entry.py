"""Offline probes at 774d1bf, supplementary to b2-round2-review.py. No network."""
import json
from pathlib import Path
import sys
import unittest
from uuid import uuid4

CORE = Path(__file__).resolve().parents[4] / 'personal-core'
sys.path[:0] = [str(CORE), str(CORE / 'tests')]
from test_research_round2_fixes import AX, CR, FIX, Round2FixFixture, inv
from research.issue import publish, publish_error
from research.sources import pubmed


def pm_records():
    data = json.loads((FIX / 'pubmed.json').read_bytes())
    full, issues, _ = pubmed.parse(json.dumps(data).encode())
    assert not issues and len(full) == 2
    item = data['result']['40000001']
    item['articleids'] = [x for x in item['articleids'] if x['idtype'] != 'doi']
    item.pop('elocationid', None)
    partial, issues, _ = pubmed.parse(json.dumps(data).encode())
    assert not issues and partial[0].keys == (('pmid', '40000001'),)
    return partial[0], full[0], full[1]


class Entry(Round2FixFixture):
    def test_late_same_edition_key(self):
        solo, enriched, _ = pm_records()
        self.add('pubmed', [solo])
        original = self.rows('SELECT wid FROM rs_work')
        self.add('pubmed', [enriched], 1)
        self.add('crossref', [CR[0]], 2)
        self.assertEqual(self.rows('SELECT wid FROM rs_work'), original)
        self.assertEqual(self.rows("SELECT wid FROM rs_key WHERE ns='doi' AND value='10.5555/example.123'"), original)

    def check_conflict(self, keep_neighbor):
        solo, enriched, neighbor = pm_records()
        self.add('pubmed', [solo])
        self.add('crossref', [CR[0]], 1)
        self.assertEqual(len(self.rows('SELECT wid FROM rs_work')), 2)
        expected = 'partial' if keep_neighbor else 'failed'
        result = self.add('pubmed', [enriched, neighbor] if keep_neighbor else [enriched], 2)
        self.assertEqual((result['accepted'], result['rejected']), (int(keep_neighbor), 1))
        self.assertEqual((result['status'], result['watermark']), (expected, None))
        self.assertEqual(self.rows('SELECT status,watermark FROM rs_run WHERE rid=?', result['rid']), [(expected,None)])
        self.assertEqual(self.rows('SELECT count(*) FROM rs_seen WHERE rid=?', result['rid']), [(int(keep_neighbor),)])

    def test_conflict_only(self):
        self.check_conflict(False)

    def test_conflict_with_good_neighbor(self):
        self.check_conflict(True)

    def test_first_publish_rejects_changed_rule_guide(self):
        self.add('arxiv', [AX[1]])
        issue = self.build()
        card, = issue['cards']
        self.assertEqual(card['guide']['matches'], [])
        card['guide']['matches'] = [{'id':str(uuid4()), 'label':'Unrelated', 'priority':2, 'paused':False}]
        before = inv(self.root)
        with self.assertRaises(ValueError):
            publish(self.root, issue)
        self.assertEqual(inv(self.root), before)

    def test_error_helper_after_recovery(self):
        self.add('arxiv', [], 0, failed=True)
        self.add('arxiv', [AX[1]], 1)
        issue = self.build(1)
        self.assertEqual(issue['manifest']['status'], 'ok')
        publish(self.root, issue)
        status = publish_error(self.root, issue['day'])
        self.assertEqual(status['lastUsable']['iid'], issue['iid'])
        self.assertEqual(status['status'], 'ok')


if __name__ == '__main__':
    unittest.main(verbosity=2)
