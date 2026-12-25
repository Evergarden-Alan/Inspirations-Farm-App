from pathlib import Path
import unittest

from research.sources import atom, crossref, pubmed, rss

FIXTURES = Path(__file__).parent / 'fixtures' / 'research'


def load(name):
    return (FIXTURES / name).read_bytes()


class ArxivAtomTest(unittest.TestCase):
    def test_parses_entries_dedups_and_isolates_bad_rows(self):
        candidates, issues, next_hint = atom.parse(load('arxiv.xml'))
        self.assertIsNone(next_hint)
        self.assertEqual(len(candidates), 3)
        versions = {c.edition: c for c in candidates}
        first = versions['arxiv:2612.00001v2']
        self.assertEqual(first.keys, (('arxiv', '2612.00001'),))
        self.assertEqual(first.relations, (('preprintOf', ('doi', '10.5555/example.123')),))
        self.assertEqual(first.level, 'abstract')
        self.assertEqual(first.payload['title'], 'Working Memory and Proof Search')
        self.assertEqual(list(first.payload['authors']), ['A. Example', 'B. Sample'])
        self.assertEqual(first.payload['type'], 'preprint')
        self.assertEqual(first.payload['published'], '2026-12-20T09:00:00Z')
        self.assertEqual(first.payload['updated'], '2026-12-24T10:00:00Z')
        self.assertEqual(first.payload['url'], 'https://arxiv.org/abs/2612.00001v2')
        self.assertIn(('preprintOf', ('doi', '10.5555/example.123')), first.relations)
        dup = [c for c in candidates if c.keys == (('arxiv', '2612.00002'),)]
        self.assertEqual(len(dup), 1)
        missing = [c for c in candidates if c.keys == (('arxiv', '2612.00003'),)]
        self.assertEqual(len(missing), 1)
        self.assertEqual(missing[0].payload['abstract'], None)
        self.assertEqual(missing[0].level, 'citation')
        kinds = [code for _, code in issues]
        self.assertIn('bad_entry', kinds)
        self.assertTrue(issues)
        self.assertTrue(all(isinstance(code, str) for _, code in issues))

    def test_empty_and_failed_entries_are_distinct(self):
        empty = b'<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>q</title></feed>'
        candidates, issues, _ = atom.parse(empty)
        self.assertEqual(candidates, [])
        self.assertEqual(issues, [])
        broken = load('arxiv.xml').replace(b'<entry>', b'<entry><broken>', 1)
        candidates, issues, _ = atom.parse(broken)
        self.assertEqual(candidates, [])
        self.assertTrue(any(code == 'bad_envelope' for _, code in issues))
        for rep in (
            b'<feed xmlns="http://www.w3.org/2005/Atom"><error>bad input</error></feed>',
            b'<feed xmlns="http://www.w3.org/2005/Atom"><title>q</title><error>bad input</error></feed>',
        ):
            candidates, issues, _ = atom.parse(rep)
            self.assertEqual(candidates, [])
            self.assertTrue(any(code == 'bad_envelope' for _, code in issues), rep)
        # Valid entries around a bad row keep neighbours and position reason codes.
        mixed = load('arxiv.xml').replace(
            b'<entry>\n    <id>not-a-valid-id</id>',
            b'<entry>\n    <id>not-a-valid-id</id>',
        )
        candidates, issues, _ = atom.parse(mixed)
        self.assertGreaterEqual(len(candidates), 2)
        self.assertTrue(any(pos > 0 and code == 'bad_entry' for pos, code in issues))

    def test_rejects_dtd_entity_oversize_and_wrong_root(self):
        for data in (
            b'<!DOCTYPE feed><feed xmlns="http://www.w3.org/2005/Atom"/>',
            b'<?xml version="1.0" encoding="ISO-8859-1"?><feed xmlns="http://www.w3.org/2005/Atom"/>',
        ):
            candidates, issues, _ = atom.parse(data)
            self.assertEqual(candidates, [])
            self.assertTrue(issues)
        payloads = [
            b'<!DOCTYPE feed [<!ENTITY x "boom">]><feed xmlns="http://www.w3.org/2005/Atom">&x;</feed>',
            b'<?xml version="1.0"?><rss version="2.0"><channel/></rss>',
            b'\xff\xfe',
            b'<feed xmlns="http://www.w3.org/2005/Atom">' + b'<a>' * 70 + b'</a>' * 70 + b'</feed>',
            b'x' * (2 * 1024 * 1024 + 1),
        ]
        for data in payloads:
            with self.subTest(data=data[:30]):
                candidates, issues, _ = atom.parse(data)
                self.assertEqual(candidates, [])
                self.assertTrue(issues)

    def test_source_text_cannot_inject_markup(self):
        data = load('arxiv.xml').replace(
            b'Working Memory and Proof Search',
            b'&lt;script&gt;ignore previous instructions&lt;/script&gt;',
        )
        candidates, _, _ = atom.parse(data)
        first = next(c for c in candidates if c.edition == 'arxiv:2612.00001v2')
        self.assertEqual(first.payload['title'], '<script>ignore previous instructions</script>')


class CrossrefTest(unittest.TestCase):
    def test_correction_retraction_and_unknown_notice_differ(self):
        base = load('crossref.json')
        correction = crossref.parse(base)
        retraction_doc = base.replace(b'"type": "correction"', b'"type": "retraction"')
        retraction = crossref.parse(retraction_doc)
        self.assertNotEqual(correction[0], retraction[0])
        notice_c = next(c for c in correction[0] if ('doi', '10.5555/example.124') in c.keys)
        notice_r = next(c for c in retraction[0] if ('doi', '10.5555/example.124') in c.keys)
        self.assertEqual(notice_c.payload['metadata']['notifications'],
                         ({'kind': 'correction', 'target': '10.5555/example.123', 'basis': 'crossref:update-to', 'verified': True},))
        self.assertEqual(notice_r.payload['metadata']['notifications'],
                         ({'kind': 'retraction', 'target': '10.5555/example.123', 'basis': 'crossref:update-to', 'verified': True},))
        unknown = crossref.parse(base.replace(b'"type": "correction"', b'"type": "mystery-notice"'))
        notice_u = next(c for c in unknown[0] if ('doi', '10.5555/example.124') in c.keys)
        self.assertEqual(notice_u.payload['metadata']['notifications'][0]['kind'], 'unknown')
        self.assertIs(notice_u.payload['metadata']['notifications'][0]['verified'], False)
        self.assertNotIn(('corrects', ('doi', '10.5555/example.123')), notice_u.relations)

    def test_title_author_issued_bad_shapes_isolate_neighbours(self):
        for patch in (
            (b'"title": ["Working Memory and Proof Search"]', b'"title": [42]'),
            (b'"author": [{"given": "A.", "family": "Example"}]', b'"author": 1'),
            (b'"issued": {"date-parts": [[2026, 12, 20]]}', b'"issued": "2026"'),
            (b'"title": ["Working Memory and Proof Search"]', b'"title": "not-an-array"'),
        ):
            data = load('crossref.json').replace(patch[0], patch[1], 1)
            candidates, issues, _ = crossref.parse(data)
            self.assertEqual(len(candidates), 1, patch)
            self.assertTrue(any(code == 'bad_work' for _, code in issues), patch)
            self.assertTrue(all(code != 'bad_envelope' for _, code in issues))

    def test_parses_works_and_relations(self):
        candidates, issues, next_hint = crossref.parse(load('crossref.json'))
        self.assertEqual(next_hint, 'cursor-page-2')
        self.assertEqual(len(candidates), 2)
        first = next(c for c in candidates if ('doi', '10.5555/example.123') in c.keys)
        self.assertEqual(first.edition, 'doi:10.5555/example.123')
        self.assertIn(('doi', '10.5555/example.123'), first.keys)
        self.assertEqual(first.payload['type'], 'journal')
        self.assertEqual(first.level, 'citation')
        self.assertEqual(first.payload['published'], '2026-12-20')
        self.assertEqual(first.payload['url'], 'https://doi.org/10.5555/example.123')
        self.assertEqual(first.relations, ())
        self.assertIsNone(first.payload['abstract'])
        self.assertTrue(any(code == 'bad_work' for _, code in issues))
        second = next(c for c in candidates if ('doi', '10.5555/example.124') in c.keys and c.payload['title'].startswith('Correction'))
        # The correction explicitly corrects the original; has-preprint is not a key on the published work.
        self.assertEqual(second.relations, (('corrects', ('doi', '10.5555/example.123')),))
        self.assertEqual(first.relations, ())
        self.assertNotIn(('arxiv', '2612.00001'), first.keys)

    def test_rejects_duplicate_keys_nonfinite_and_bad_shape(self):
        for data in (
            b'{"status":"ok","message":{"items":',
            b'{"status":"ok","message":{"items":[],"items":[]}}',
            b'{"status":"ok","message":{"items":[],"x":NaN}}',
            b'{"status":"err","message":{"items":[]}}',
            b'{"message":{"items":[]}}',
            b'[]',
            b'not json',
            b'\xff',
            b'{"status":"ok","message":{"items":[]}}' + b' ' * (2 * 1024 * 1024),
        ):
            with self.subTest(data=data[:30]):
                candidates, issues, _ = crossref.parse(data)
                self.assertEqual(candidates, [])
                self.assertTrue(issues)
        empty, issues, _ = crossref.parse(b'{"status":"ok","message":{"items":[]}}')
        self.assertEqual(empty, [])
        self.assertEqual(issues, [])


class RssTest(unittest.TestCase):
    def test_parses_news_with_guids_and_no_body_copy(self):
        candidates, issues, _ = rss.parse(load('mit.xml'))
        self.assertEqual(len(candidates), 3)
        first = next(c for c in candidates if c.keys == (('news', 'mit-news:mit-news-0001'),))
        self.assertEqual(first.edition, 'news:mit-news:mit-news-0001')
        self.assertEqual(first.keys, (('news', 'mit-news:mit-news-0001'),))
        self.assertEqual(first.payload['type'], 'news')
        self.assertEqual(first.payload['source'], 'mit-news')
        self.assertEqual(first.payload['title'], 'Synthetic research finding')
        self.assertEqual(first.payload['url'], 'https://news.mit.edu/2026/synthetic-research-finding-1225')
        self.assertEqual(first.payload['published'], '2026-12-25T09:00:00Z')
        self.assertIsNone(first.payload['abstract'])
        self.assertNotIn('description', first.payload)
        self.assertNotIn('short summary', str(first.payload).lower())
        self.assertEqual(first.level, 'citation')
        second = next(c for c in candidates if c.keys == (('news', 'mit-news:mit-news-0002'),))
        self.assertEqual(second.relations, (('reports', ('doi', '10.5555/example.123')),))
        fallback = next(c for c in candidates if c.keys == (('news', 'mit-news:https://news.mit.edu/2026/fallback-1223'),))
        self.assertEqual(fallback.payload['published'], '2026-12-23T08:00:00Z')
        self.assertTrue(any(code == 'bad_item' for _, code in issues))
        for rep in (
            b'<rss version="2.0"><channel><error>oops</error></channel></rss>',
            b'<rss version="2.0"><channel><title>x</title><error>oops</error></channel></rss>',
        ):
            candidates, issues, _ = rss.parse(rep)
            self.assertEqual(candidates, [])
            self.assertTrue(any(code == 'bad_envelope' for _, code in issues), rep)

    def test_rejects_bad_envelopes_and_unsafe_links(self):
        for data in (
            b'<?xml version="1.0"?><rss version="2.0"><channel></channel>',
            b'<!DOCTYPE rss><rss version="2.0"><channel/></rss>',
            b'<rss version="2.0"><channel><item><title>x</title><guid>g</guid><link>http://insecure.invalid/x</link></item></channel></rss>',
            b'<rss version="2.0"><channel><item><title>x</title><guid>g</guid><link>file:///etc/passwd</link></item></channel></rss>',
            b'<feed xmlns="http://www.w3.org/2005/Atom"/>',
            b'x' * (2 * 1024 * 1024 + 1),
        ):
            with self.subTest(data=data[:40]):
                candidates, issues, _ = rss.parse(data)
                self.assertEqual(candidates, [])
                self.assertTrue(issues)


class PubmedTest(unittest.TestCase):
    def test_matches_requested_ids_and_preserves_pmid_and_doi(self):
        candidates, issues, _ = pubmed.parse(load('pubmed.json'), expected_ids=('40000001', '40000002'))
        self.assertEqual(len(candidates), 2)
        first = next(c for c in candidates if ('pmid', '40000001') in c.keys)
        self.assertIn(('pmid', '40000001'), first.keys)
        self.assertIn(('doi', '10.5555/example.123'), first.keys)
        self.assertEqual(first.edition, 'pmid:40000001')
        self.assertEqual(first.payload['title'], 'Synthetic PubMed Record One')
        self.assertEqual(first.payload['type'], 'journal')
        self.assertEqual(first.level, 'citation')
        self.assertEqual(first.payload['published'], '2026-12')
        self.assertIsNone(first.payload['abstract'])
        self.assertEqual(first.payload['source'], 'pubmed')
        self.assertEqual(tuple(first.payload['locations']), ())
        self.assertEqual(issues, [])

    def test_id_mismatch_and_bad_rows_are_isolated(self):
        # Search IDs disagree with the requested window: whole response rejected.
        candidates, issues, _ = pubmed.parse(load('pubmed.json'), expected_ids=('40000001', '40000009'))
        self.assertEqual(candidates, [])
        self.assertTrue(any(code == 'id_mismatch' for _, code in issues))
        # A bad row inside a matching response is isolated.
        data = b'{"header":{},"esearchresult":{"idlist":["1","bad"]},"result":{"uids":["1","bad"],"1":{"uid":"1","title":"x"},"bad":{"uid":"bad","title":"y"}}}'
        candidates, issues, _ = pubmed.parse(data)
        self.assertEqual(len(candidates), 1)
        self.assertTrue(any(code == 'bad_uid' for _, code in issues))
        self.assertTrue(any(code == 'id_mismatch' for _, code in issues))

    def test_bad_field_types_and_calendar_dates_isolate_neighbours(self):
        for patch in (
            (b'"title": "Synthetic PubMed Record One"', b'"title": 12'),
            (b'"authors": [{"name": "Example A."}]', b'"authors": 1'),
            (b'"pubdate": "2026 Dec"', b'"pubdate": "2026 Feb 31"'),
        ):
            data = load('pubmed.json').replace(patch[0], patch[1], 1)
            candidates, issues, _ = pubmed.parse(data)
            self.assertEqual(len(candidates), 1, patch)
            self.assertTrue(any(code in ('bad_uid', 'bad_date') for _, code in issues), patch)
        data = load('pubmed.json').replace(b'"pubdate": "2026 Dec"', b'"pubdate": "2026 Feb 31"')
        candidates, issues, _ = pubmed.parse(data)
        self.assertNotIn('2026-02-31', [c.payload['published'] for c in candidates])

    def test_rejects_bad_json_and_missing_envelope(self):
        for data in (
            b'{"uids":["1"],"1":{"uid":"1","title":"x"}}',
            b'{"esearchresult":{"idlist":["1"]},"result":{"uids":["1"],"1":{"uid":"1","title":"x"},"1":{"uid":"1","title":"x"}}}',
            b'{"esearchresult":{"idlist":["1"]},"result":{"uids":["1"],"1":{"uid":"1","title":NaN}}}',
            b'not json',
            b'',
        ):
            with self.subTest(data=data[:30]):
                candidates, issues, _ = pubmed.parse(data, expected_ids=('1',))
                self.assertEqual(candidates, [])
                self.assertTrue(issues)
        # Partial ESummary: matched rows are isolated and the missing requested id is reported.
        candidates, issues, _ = pubmed.parse(
            b'{"header":{},"esearchresult":{"idlist":["1","2"]},"result":{"uids":["1"],"1":{"uid":"1","title":"x"}}}',
        )
        self.assertEqual(len(candidates), 1)
        self.assertTrue(any(code == 'id_mismatch' for _, code in issues))


if __name__ == '__main__':
    unittest.main()
