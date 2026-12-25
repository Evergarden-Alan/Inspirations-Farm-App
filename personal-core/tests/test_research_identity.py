import unittest

from research.identity import arxiv_key, doi_key, news_key, pmid_key
from research.types import Candidate
from research.identity import notification_target, reports_target, resolve


def cand(keys, relations=(), source='arxiv', edition='arxiv:2612.00001v1'):
    return Candidate(
        source=source,
        keys=tuple(keys),
        edition=edition,
        payload={'title': 'Example title'},
        relations=tuple(relations),
    )


class IdentityTest(unittest.TestCase):
    def test_exact(self):
        self.assertEqual(doi_key(' https://doi.org/10.1234/Ab.C '), '10.1234/ab.c')
        self.assertEqual(arxiv_key('2612.00001v12'), ('2612.00001', 12))
        self.assertEqual(arxiv_key('astro-ph/9901001v2'), ('astro-ph/9901001', 2))
        with self.assertRaises(ValueError):
            doi_key('bad')
        with self.assertRaises(ValueError):
            arxiv_key('2612.00001v0')

    def test_doi_prefixes_punctuation_and_rejections(self):
        self.assertEqual(doi_key('doi:10.1002/(SICI)1097-0258'), '10.1002/(sici)1097-0258')
        self.assertEqual(doi_key('http://dx.doi.org/10.5555/ABC'), '10.5555/abc')
        self.assertEqual(doi_key('10.1234/A.B;C'), '10.1234/a.b;c')
        for bad in ('', '   ', '10.1234/', '10./x', '10.1234/a b', '10.1234/a\nb',
                    '10.1234/a%2Fb', 'doi:https://doi.org/10.1234/a',
                    'https://example.invalid/10.1234/a', 'doi:doi:10.1234/a'):
            with self.assertRaises(ValueError):
                doi_key(bad)

    def test_arxiv_versions_and_shapes(self):
        self.assertEqual(arxiv_key('2612.00001'), ('2612.00001', None))
        self.assertEqual(arxiv_key('arXiv:2612.00001v2'), ('2612.00001', 2))
        self.assertEqual(arxiv_key('https://arxiv.org/abs/2612.00001v3'), ('2612.00001', 3))
        self.assertEqual(arxiv_key('astro-ph/9901001'), ('astro-ph/9901001', None))
        for bad in ('', '2612.00001v', '2612.00001v01', '2612.00001v-1',
                    '2612.00001abc', '2613.00001', 'astro-ph/9901001v0',
                    'hep-th/12345', 'https://example.invalid/abs/2612.00001v2'):
            with self.assertRaises(ValueError):
                arxiv_key(bad)

    def test_other_namespaces(self):
        self.assertEqual(pmid_key(' 0012345 '), '12345')
        self.assertEqual(pmid_key('PMID:12345'), '12345')
        with self.assertRaises(ValueError):
            pmid_key('0')
        self.assertEqual(news_key('mit-news', 'abc-123'), ('news', 'mit-news:abc-123'))
        with self.assertRaises(ValueError):
            news_key('Mit News', 'abc')

    def test_resolution_states(self):
        known = {('arxiv', '2612.00001'): 'w1'}
        self.assertEqual(resolve(cand([('arxiv', '2612.00001')]), known, set()), ('attach', 'w1'))
        self.assertEqual(resolve(cand([('arxiv', '2612.99999')]), known, set()), ('new', None))
        self.assertEqual(resolve(cand([]), known, set()), ('reject', None))
        conflict = {('arxiv', '2612.00001'): 'w1', ('doi', '10.1234/a'): 'w2'}
        self.assertEqual(
            resolve(cand([('arxiv', '2612.00001'), ('doi', '10.1234/a')]), conflict, set()),
            ('reject', None),
        )

    def test_titles_do_not_merge_and_unverified_mentions_stay_separate(self):
        known = {('doi', '10.1234/a'): 'w1'}
        # Same title but a different DOI/work: identity comes only from keys.
        other = Candidate(
            source='crossref', keys=(('doi', '10.1234/b'),), edition='doi:10.1234/b',
            payload={'title': 'Example title'}, relations=(),
        )
        self.assertEqual(resolve(other, known, set()), ('new', None))
        # A preprint mentioning a DOI without a verified edge is not attached.
        mention = cand(
            [('arxiv', '2612.99999')],
            relations=(('preprintOf', ('doi', '10.1234/a')),),
        )
        self.assertEqual(resolve(mention, known, set()), ('new', None))
        verified = {(('arxiv', '2612.99999'), ('doi', '10.1234/a'), 'preprintOf')}
        self.assertEqual(resolve(mention, known, verified), ('attach', 'w1'))

    def test_verified_edges_conflict_and_news_direction(self):
        known = {('arxiv', '2612.00001'): 'w1', ('doi', '10.1234/x'): 'w2'}
        own = cand([('arxiv', '2612.00001')], relations=(('preprintOf', ('doi', '10.1234/x')),))
        edge = {(('arxiv', '2612.00001'), ('doi', '10.1234/x'), 'preprintOf')}
        self.assertEqual(resolve(own, known, edge), ('review', 'w1'))
        # News citation verified in the candidate -> paper direction folds into the paper.
        paper = {('doi', '10.1234/a'): 'w1'}
        news = cand(
            [('news', 'mit-news:1')],
            relations=(('reports', ('doi', '10.1234/a')),),
            source='mit-news', edition='news:mit-news:1',
        )
        good = {(('news', 'mit-news:1'), ('doi', '10.1234/a'), 'reports')}
        self.assertEqual(resolve(news, paper, good), ('new', None))
        # Opposite direction does not merge.
        reverse = {(('doi', '10.1234/a'), ('news', 'mit-news:1'), 'reports')}
        self.assertEqual(resolve(news, paper, reverse), ('new', None))
        # A news item with no paper key is its own work, never rejected.
        self.assertEqual(resolve(cand([('news', 'mit-news:2')], source='mit-news'), {}, set()), ('new', None))

    def test_verified_edge_with_unknown_target_does_not_attach(self):
        mention = cand([('arxiv', '2612.99999')], relations=(('preprintOf', ('doi', '10.1234/missing')),))
        edge = {(('arxiv', '2612.99999'), ('doi', '10.1234/missing'), 'preprintOf')}
        self.assertEqual(resolve(mention, {}, edge), ('new', None))


if __name__ == '__main__':
    unittest.main()


class Round2IdentityTest(unittest.TestCase):
    def test_doi_rejects_controls_and_keeps_non_ascii_case(self):
        with self.assertRaises(ValueError):
            doi_key('10.1234/A\x00B')
        with self.assertRaises(ValueError):
            doi_key('10.1234/A\x7fB')
        self.assertNotEqual(doi_key('10.1234/Ä'), doi_key('10.1234/ä'))
        self.assertEqual(doi_key('10.1234/ABC'), '10.1234/abc')

    def test_candidate_is_recursively_immutable_and_has_json_projection(self):
        from research.types import payload_json
        source = {'title': 'T', 'rights': {'display': True}, 'authors': ['A']}
        candidate = Candidate(source='arxiv', keys=(('arxiv', '2612.00001'),),
                              edition='arxiv:2612.00001v1', payload=source)
        source['rights']['display'] = False
        source['authors'].clear()
        self.assertEqual(candidate.payload['rights']['display'], True)
        self.assertEqual(tuple(candidate.payload['authors']), ('A',))
        with self.assertRaises((TypeError, AttributeError)):
            candidate.payload['rights']['display'] = False
        with self.assertRaises((TypeError, AttributeError)):
            candidate.payload['authors'] = []
        projected = payload_json(candidate)
        self.assertEqual(projected, {'title': 'T', 'rights': {'display': True}, 'authors': ['A']})
        projected['rights']['display'] = False
        self.assertEqual(candidate.payload['rights']['display'], True)

    def test_corrects_and_candidate_never_share_identity(self):
        known = {('doi', '10.5555/example.123'): 'w-paper'}
        notice = cand([('doi', '10.5555/example.124')], edition='doi:10.5555/example.124', source='crossref')
        notice_with_edge = Candidate(
            source='crossref', keys=(('doi', '10.5555/example.124'),),
            edition='doi:10.5555/example.124', payload={'title': 'Retraction'},
            relations=(('corrects', ('doi', '10.5555/example.123')),),
        )
        edge = {(('doi', '10.5555/example.124'), ('doi', '10.5555/example.123'), 'corrects')}
        status, wid = resolve(notice_with_edge, known, edge)
        self.assertEqual(status, 'new')
        self.assertIsNone(wid)
        pending = Candidate(
            source='crossref', keys=(('arxiv', '2612.00002'),),
            edition='arxiv:2612.00002v1', payload={'title': 'Candidate'},
            relations=(('candidate', ('doi', '10.5555/example.123')),),
        )
        pending_edge = {(('arxiv', '2612.00002'), ('doi', '10.5555/example.123'), 'candidate')}
        self.assertEqual(resolve(pending, known, pending_edge), ('new', None))
        # Wrong direction of a verified edge does not attach either.
        wrong = {(('doi', '10.5555/example.123'), ('doi', '10.5555/example.124'), 'corrects')}
        self.assertEqual(resolve(notice_with_edge, known, wrong), ('new', None))

    def test_verified_preprint_edge_still_attaches_but_reports_only_folds_display(self):
        known = {('doi', '10.5555/example.123'): 'w-paper'}
        preprint = Candidate(
            source='arxiv', keys=(('arxiv', '2612.00001'),), edition='arxiv:2612.00001v1',
            payload={'title': 'Preprint'},
            relations=(('preprintOf', ('doi', '10.5555/example.123')),),
        )
        edge = {(('arxiv', '2612.00001'), ('doi', '10.5555/example.123'), 'preprintOf')}
        self.assertEqual(resolve(preprint, known, edge), ('attach', 'w-paper'))
        news = Candidate(
            source='mit-news', keys=(('news', 'mit-news:1'),), edition='news:mit-news:1',
            payload={'title': 'Report'},
            relations=(('reports', ('doi', '10.5555/example.123')),),
        )
        news_edge = {(('news', 'mit-news:1'), ('doi', '10.5555/example.123'), 'reports')}
        self.assertEqual(resolve(news, known, news_edge), ('new', None))
        from research.identity import reports_target, notification_target
        self.assertEqual(reports_target(news, known, news_edge), 'w-paper')
        self.assertEqual(reports_target(news, known, set()), None)
        reverse = {(('doi', '10.5555/example.123'), ('news', 'mit-news:1'), 'reports')}
        self.assertEqual(reports_target(news, known, reverse), None)
        notice = Candidate(
            source='crossref', keys=(('doi', '10.5555/example.124'),), edition='doi:10.5555/example.124',
            payload={'title': 'Retraction'},
            relations=(('corrects', ('doi', '10.5555/example.123')),),
        )
        noticed = {(('doi', '10.5555/example.124'), ('doi', '10.5555/example.123'), 'corrects')}
        self.assertEqual(notification_target(notice, known, noticed), 'w-paper')
        self.assertEqual(notification_target(notice, known, set()), None)
        # Two parties already distinct works stay distinct; both cannot collapse.
        both = {('doi', '10.5555/example.123'): 'w-paper', ('doi', '10.5555/example.124'): 'w-other'}
        self.assertEqual(resolve(notice, both, noticed), ('attach', 'w-other'))
        self.assertEqual(notification_target(notice, both, noticed), 'w-paper')

    def test_notice_arriving_before_original_is_new_and_later_links(self):
        known = {}
        notice = Candidate(
            source='crossref', keys=(('doi', '10.5555/example.124'),), edition='doi:10.5555/example.124',
            payload={'title': 'Retraction'},
            relations=(('corrects', ('doi', '10.5555/example.123')),),
        )
        noticed = {(('doi', '10.5555/example.124'), ('doi', '10.5555/example.123'), 'corrects')}
        self.assertEqual(resolve(notice, known, noticed), ('new', None))
        self.assertEqual(notification_target(notice, known, noticed), None)
        later = {('doi', '10.5555/example.124'): 'w-notice', ('doi', '10.5555/example.123'): 'w-paper'}
        self.assertEqual(notification_target(notice, later, noticed), 'w-paper')
