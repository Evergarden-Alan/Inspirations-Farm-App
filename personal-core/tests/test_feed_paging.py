import unittest
from feed.paging import due_kind, offset_for, token, fold


class PagingTest(unittest.TestCase):
    def test_calendar(self):
        def status(d):
            return due_kind({'deadlineKind': 'date', 'deadlineDate': d}, '2026-12-26')
        self.assertEqual([status(x) for x in ['2026-12-25', '2026-12-26', '2027-01-01', '2027-01-02']],
                         ['past', 'week', 'week', 'future'])
        self.assertEqual(fold(' Python '), 'python')

    def test_cursor(self):
        f = {'view': 'saved', 'limit': 15}
        c = token('a', f, 15)
        self.assertEqual(offset_for(c, 'a', f), 15)
        with self.assertRaisesRegex(ValueError, 'snapshot_changed'):
            offset_for(c, 'b', f)
        with self.assertRaisesRegex(ValueError, 'invalid'):
            offset_for(c, 'a', dict(f, limit=20))
