import unittest
from feed.digest import deadline, match_report

DAY = '2026-12-24'
URL = 'https://example.invalid/ad/1'


def report(*urls):
    return (f'科研助理日报 {DAY} 新增 {len(urls)} 条\n' + ''.join(
        f'{i}. 示例\n城市：甲市\n关键要求：数据分析\n来源：{u}\n'
        for i, u in enumerate(urls, 1))).encode()


class DigestTest(unittest.TestCase):
    def test_deadline(self):
        for raw, kind in [('长期有效', 'long_term'), ('招满即止', 'until_filled'),
                          ('2027-02-29', 'unknown'), ('3月', 'unknown'), (None, 'unknown')]:
            self.assertEqual(deadline(raw), (kind, None))
        self.assertEqual(deadline('2028-02-29'), ('date', '2028-02-29'))

    def test_exact(self):
        m, errors = match_report(report(URL, URL+'?b'), DAY, {URL})
        self.assertEqual(m, {URL: dict(line=2, city='甲市', requirement='数据分析')})
        self.assertEqual(errors, [('digest', 6, 'unmatched')])
        m, errors = match_report(report(URL).replace('甲市'.encode(), b''), DAY, {URL})
        self.assertIsNone(m[URL]['city']); self.assertTrue(errors)

    def test_unsafe_blocks(self):
        for blob in [None, b'\xff', report(URL, URL), report(URL).replace(b'24 ', b'25 '),
                     report(URL).split('来源'.encode())[0], report(URL)+b'extra']:
            m, errors = match_report(blob, DAY, {URL})
            self.assertEqual(m, {}); self.assertTrue(errors)
