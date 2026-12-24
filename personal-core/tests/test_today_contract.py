import json, unittest
from pathlib import Path
from farm_core.today import validate

class Contract(unittest.TestCase):
    def test_shared(self):
        cases = json.loads((Path(__file__).parent/'fixtures/today/cases.json').read_text())
        self.assertEqual(len(cases), 14)
        self.assertEqual(len({x['name'] for x in cases}), 14)
        for x in cases:
            with self.subTest(case=x['name']):
                if x['accepted']:
                    self.assertEqual(validate(x['target'], x['body']), x['body'])
                else:
                    with self.assertRaises(ValueError):
                        validate(x['target'], x['body'])

class EdgeCases(unittest.TestCase):
    def test_sorting_does_not_mutate_input(self):
        target = '2026-12-24'
        body = {
            'date': target, 'revision': 's1', 'coverage': 'complete',
            'slots': [
                {'ruleId': 'b', 'slotId': 'two', 'localStartDate': target, 'title': '同名', 'startsAt': f'{target}T10:00:00+08:00', 'endsAt': None},
                {'ruleId': 'a', 'slotId': 'one', 'localStartDate': target, 'title': '同名', 'startsAt': f'{target}T10:00:00+08:00', 'endsAt': None},
            ],
        }
        original = list(body['slots'])
        result = validate(target, body)
        self.assertEqual([r['ruleId'] for r in result['slots']], ['a', 'b'])
        self.assertEqual(body['slots'], original)

    def test_rejects_invalid_shapes_and_values(self):
        target = '2026-12-24'
        base = {'date': target, 'revision': 's1', 'coverage': 'complete', 'slots': []}
        for bad_target in ('2026-02-30', '1999-12-31', '2100-01-01', '2026-12-24T00:00:00+08:00'):
            with self.assertRaises(ValueError):
                validate(bad_target, base)
        for row in (
            {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': '', 'startsAt': f'{target}T10:00:00+08:00', 'endsAt': None},
            {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': ' x ', 'startsAt': f'{target}T10:00:00+08:00', 'endsAt': None},
            {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': 'a' * 121, 'startsAt': f'{target}T10:00:00+08:00', 'endsAt': None},
            {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': 'a\u0007', 'startsAt': f'{target}T10:00:00+08:00', 'endsAt': None},
            {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': 'x', 'startsAt': f'{target}T10:00:30+08:00', 'endsAt': None},
            {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': 'x', 'startsAt': f'{target}T10:00:00+09:00', 'endsAt': None},
        ):
            with self.assertRaises(ValueError):
                validate(target, dict(base, slots=[row]))
        with self.assertRaises(ValueError):
            validate(target, {**base, 'slots': 'nope'})
        with self.assertRaises(ValueError):
            validate(target, None)
        # midnight (before the window) on that calendar date is rejected; 04:00 is accepted
        bad = {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': '午夜', 'startsAt': f'{target}T00:00:00+08:00', 'endsAt': None}
        with self.assertRaises(ValueError):
            validate(target, dict(base, slots=[bad]))
        ok = {'ruleId': 'a', 'slotId': 's', 'localStartDate': target, 'title': '四点', 'startsAt': f'{target}T04:00:00+08:00', 'endsAt': None}
        self.assertEqual(validate(target, dict(base, slots=[ok]))['slots'][0]['title'], '四点')
