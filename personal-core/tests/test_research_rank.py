import unittest

from research.evidence import eligible, validate_blocks
from research.rank import blend, classify, match, sort_key


def record(**patch):
    base = dict(
        wid='w-1', vid='v-1', title='Working memory training', abstract='A randomized trial.',
        level='abstract', status='active', type='journal', trusted_source=True,
        rights={'display': True}, updated=1_700_000_000, method=True, relevance=0,
    )
    base.update(patch)
    return base


def interest(ident='i1', terms=('working memory',), paused=False, priority=2, mode='light'):
    return dict(id=ident, label=ident, terms=list(terms), priority=priority, mode=mode, paused=paused)


class RankTest(unittest.TestCase):
    def test_eligible(self):
        self.assertTrue(eligible(record()))
        self.assertFalse(eligible(record(status='withdrawn')))
        self.assertFalse(eligible(record(status='check')))
        self.assertFalse(eligible(record(trusted_source=False)))
        self.assertFalse(eligible(record(rights={})))
        self.assertFalse(eligible(record(rights={'display': False})))
        self.assertFalse(eligible(record(level='unknown')))
        # Citation is a library clue only, never a discovery.
        self.assertTrue(eligible(record(level='citation'), for_brief=False))
        self.assertFalse(eligible(record(level='citation'), for_brief=True))
        # Abstract-only and full are both brief-eligible; evidence level is not upgraded.
        self.assertTrue(eligible(record(level='full')))
        self.assertFalse(eligible(record(wid='')))
        self.assertFalse(eligible(record(abstract=None, level='citation')))
        # Opposite evidence is still eligible; only invalidity blocks.
        self.assertTrue(eligible(record(contradicts=['w-0'])))
        self.assertTrue(eligible(record(method=False)))

    def test_match_direct_terms_are_folded_and_explainable(self):
        interests = [
            interest('i2', ['café']),
            interest('i1', ['Working', 'memory']),
            interest('i3', ['sleep'], paused=True),
        ]
        hits = match(record(title='WORKING MEMORY in school'), interests)
        self.assertEqual(hits, ['i1'])
        self.assertEqual(match(record(title='sleep and cognition', abstract=''), interests), [])
        self.assertEqual(
            match(record(title='nothing', abstract='A study of Cafe\u0301 culture'), interests),
            ['i2'],
        )
        # Terms match title or abstract as plain text, not regex.
        regexes = [interest('rx', ['.*'])]
        self.assertEqual(match(record(title='plain title', abstract='plain'), regexes), [])
        self.assertEqual(match(record(title='A.*B', abstract=''), regexes), ['rx'])

    def test_direct_reason_and_bridge_require_traceable_basis(self):
        rec = record()
        self.assertEqual(classify(rec, ['i1'], []), {'direct': True, 'bridge': False, 'explore': True, 'reasons': ['direct']})
        self.assertEqual(classify(rec, [], []), {'direct': False, 'bridge': False, 'explore': True, 'reasons': []})
        self.assertEqual(
            classify(rec, ['i1'], ['method:attention']),
            {'direct': True, 'bridge': True, 'explore': True, 'reasons': ['direct', 'bridge']},
        )
        self.assertEqual(
            classify(rec, [], ['']),
            {'direct': False, 'bridge': False, 'explore': True, 'reasons': []},
        )
        # No method/result evidence and no traceable basis: still eligible as explore,
        # but cannot be promoted to a bridge.
        self.assertEqual(
            classify(record(method=False), [], ['method:attention'])['bridge'],
            False,
        )
        # Retracted/withdrawn cannot be promoted at all.
        self.assertEqual(
            classify(record(status='withdrawn'), ['i1'], ['method:attention']),
            {'direct': False, 'bridge': False, 'explore': False, 'reasons': []},
        )

    def test_sort_key_order(self):
        newer = sort_key(record(wid='w-2', updated=1_800_000_000, method=True, relevance=0))
        older = sort_key(record(wid='w-1', updated=1_700_000_000, method=True, relevance=0))
        self.assertLess(newer, older)
        with_method = sort_key(record(wid='w-3', method=True, relevance=0))
        approach = sort_key(record(wid='w-4', method=False, relevance=0))
        self.assertLess(with_method, approach)
        direct = sort_key(record(wid='w-5', method=True, relevance=0))
        broad = sort_key(record(wid='w-6', method=True, relevance=2))
        self.assertLess(direct, broad)
        tie_a = sort_key(record(wid='w-a', method=True, relevance=0, updated=1_700_000_000))
        tie_b = sort_key(record(wid='w-b', method=True, relevance=0, updated=1_700_000_000))
        self.assertLess(tie_a, tie_b)
        # Input order cannot change keys.
        records = [record(wid=f'w-{i}', updated=1_700_000_000 + i, method=i % 2 == 0) for i in range(5)]
        forward = sorted(records, key=sort_key)
        backward = sorted(list(reversed(records)), key=sort_key)
        self.assertEqual([r['wid'] for r in forward], [r['wid'] for r in backward])

    def test_blend_contract_and_dedup(self):
        self.assertEqual(blend([['a', 'b'], ['a'], ['c']], [50, 0, 50], 3), [('a', 0), ('c', 2), ('b', 0)])
        self.assertEqual(blend([['a', 'b'], [], []], [100, 0, 0], 5), [('a', 0), ('b', 0)])
        self.assertEqual(blend([[], ['a'], ['c']], [100, 0, 0], 2), [])
        self.assertEqual(blend([['a'], ['a'], ['a']], [34, 33, 33], 3), [('a', 0)])
        self.assertEqual(blend([['a'], ['b'], ['c']], [34, 33, 33], 2), [('a', 0), ('b', 1)])
        self.assertEqual(blend([[], [], []], [60, 20, 20], 5), [])
        self.assertEqual(blend([['a', 'b', 'c'], [], []], [100, 0, 0], 0), [])
        with self.assertRaises(ValueError):
            blend([['a'], [], []], [60, 20, 19], 1)
        with self.assertRaises(ValueError):
            blend([['a'], [], []], [60, 20], 1)
        with self.assertRaises(ValueError):
            blend([['a'], [], []], [60, 20, 20], -1)
        with self.assertRaises(ValueError):
            blend([['a'], [], []], [True, 0, 100], 1)

    def test_validate_blocks(self):
        vid = 'v-1'
        blocks = [
            {'kind': 'fact', 'text': 'The abstract reports a randomized trial.', 'refs': [{'vid': vid, 'locator': 'Abstract'}]},
            {'kind': 'explanation', 'text': 'A plain-language analogy.', 'refs': []},
        ]
        self.assertEqual(validate_blocks(blocks, origin='source', allowed_vids={vid}), blocks)
        for bad in (
            'not a list',
            [{'kind': 'fact', 'text': '', 'refs': []}],
            [{'kind': 'method', 'text': 'x', 'refs': []}],
            [{'kind': 'fact', 'text': 'x', 'refs': [], 'extra': 1}],
            [{'kind': 'fact', 'text': 'x', 'refs': [{'vid': 'other', 'locator': 'x'}]}],
            [{'kind': 'fact', 'text': 'x', 'refs': [{'vid': vid, 'locator': ''}]}],
            [{'kind': 'fact', 'text': 'x' * 2001, 'refs': []}],
            [{'kind': 'fact', 'text': 'x', 'refs': 'bad'}],
        ):
            with self.assertRaises(ValueError):
                validate_blocks(bad, origin='source', allowed_vids={vid})
        for origin in ('source', 'rule', 'model', 'fixture'):
            self.assertEqual(validate_blocks([], origin=origin, allowed_vids=set()), [])
        with self.assertRaises(ValueError):
            validate_blocks([], origin='user', allowed_vids=set())


if __name__ == '__main__':
    unittest.main()
