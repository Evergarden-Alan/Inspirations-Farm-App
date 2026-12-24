import unittest
from feed.ledger import merge_ledger

URL = 'https://example.invalid/ad/1'
ROW = dict(url=URL, title='样例公告', org='样例机构',
           first_seen='2026-01-03', deadline='招满即止')


class LedgerTests(unittest.TestCase):
    def test_replay_and_revision(self):
        old, errors = merge_ledger({}, {'items': [ROW, ROW]})
        self.assertEqual(errors, [])
        self.assertEqual(list(old), [URL])
        self.assertEqual(merge_ledger(old, {'items': [ROW]}), (old, []))
        revised = dict(ROW, first_seen='2026-01-06', deadline='2026-03-01', saved=True)
        new, errors = merge_ledger(old, {'items': [revised]})
        self.assertEqual(errors, [])
        self.assertEqual(old[URL]['deadlineRaw'], '招满即止')
        self.assertEqual(new[URL]['firstSeenDate'], '2026-01-03')
        self.assertEqual(new[URL]['deadlineRaw'], '2026-03-01')
        self.assertNotIn('saved', new[URL])

    def test_bad_rows_do_not_drop_valid_neighbors(self):
        other = dict(ROW, url=URL + '?group=b', deadline=None)
        rows = [ROW, None, dict(ROW, first_seen='2026-02-30'), other,
                dict(ROW, title=' '), dict(ROW, url='not a link')]
        data, errors = merge_ledger({}, {'items': rows})
        self.assertEqual(len(data), 2)
        self.assertIsNone(data[other['url']]['deadlineRaw'])
        self.assertEqual(errors, [(2, 'fields'), (3, 'date'), (5, 'fields'), (6, 'url')])
        self.assertEqual(merge_ledger(data, {'items': []}), (data, []))

    def test_conflicting_rows_preserve_prior_version(self):
        old, _ = merge_ledger({}, {'items': [ROW]})
        rows = [dict(ROW, title='甲'), dict(ROW, title='乙'), ROW]
        new, errors = merge_ledger(old, {'items': rows})
        self.assertEqual(new, old)
        self.assertEqual(errors, [(2, 'conflict')])

    def test_bad_envelope_is_not_zero_results(self):
        for doc in (None, {}, {'items': 'wrong'}):
            with self.assertRaises(ValueError):
                merge_ledger({}, doc)
