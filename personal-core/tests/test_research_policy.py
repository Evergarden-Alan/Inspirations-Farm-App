import unittest

from research.policy import DEFAULT_CONFIG, choose_mode, validate_preferences


def uuid(n):
    return f'00000000-0000-4000-8000-{n:012d}'


def interest(n=1, **patch):
    value = {
        'id': uuid(n), 'label': f'关注 {n}', 'terms': ['认知实验'],
        'priority': 2, 'mode': 'light', 'paused': False,
    }
    value.update(patch)
    return value


class PolicyTest(unittest.TestCase):
    def test_defaults_and_empty_interests(self):
        self.assertEqual(DEFAULT_CONFIG, {'interests': [], 'mix': [0, 0, 100], 'limit': 10})
        self.assertEqual(validate_preferences(DEFAULT_CONFIG), DEFAULT_CONFIG)
        self.assertEqual(validate_preferences({'interests': [], 'mix': [60, 20, 20], 'limit': 10})['mix'], [60, 20, 20])

    def test_choose_mode_contract(self):
        a = dict(priority=2, mode='deep', paused=False, id='a')
        b = dict(a, mode='light', id='b')
        self.assertEqual(choose_mode('paper', None, [b, a]), ('deep', 'a'))
        self.assertEqual(choose_mode('paper', None, [a, b]), ('deep', 'a'))
        self.assertEqual(choose_mode('paper', None, [a, dict(b, priority=3)]), ('light', 'b'))
        self.assertEqual(choose_mode('paper', None, [a, dict(b, priority=1)]), ('deep', 'a'))
        self.assertEqual(choose_mode('paper', 'light', [a]), ('light', None))
        self.assertEqual(choose_mode('paper', 'deep', []), ('deep', None))
        self.assertEqual(choose_mode('paper', None, [dict(a, paused=True)]), ('light', None))
        self.assertEqual(choose_mode('news', 'deep', [a]), ('news', None))
        self.assertEqual(choose_mode('paper', None, []), ('light', None))

    def test_invalid_configs(self):
        good = {'interests': [interest()], 'mix': [60, 20, 20], 'limit': 10}
        self.assertEqual(validate_preferences(good)['interests'][0]['id'], uuid(1))
        bad_cases = [
            dict(good, mix=[60, 20, 19]),
            dict(good, mix=[0, 0, 0]),
            dict(good, mix=[-1, 51, 50]),
            dict(good, mix=[True, 0, 100]),
            dict(good, mix=[101, -1, 0]),
            dict(good, mix=[60, 20]),
            dict(good, mix=[60, 20, 20.0]),
            dict(good, limit=0),
            dict(good, limit=31),
            dict(good, limit=True),
            dict(good, extra=1),
            dict(good, interests=[interest(1), interest(2, id=uuid(1))]),
            dict(good, interests=[interest(1, label='Café'), interest(2, label='Café')]),
            dict(good, interests=[interest(1, label='AI'), interest(2, label='ai')]),
            dict(good, interests=[interest(1, label='')]),
            dict(good, interests=[interest(1, label='x' * 81)]),
            dict(good, interests=[interest(1, terms=[])]),
            dict(good, interests=[interest(1, terms=[''])]),
            dict(good, interests=[interest(1, terms=['x' * 81])]),
            dict(good, interests=[interest(1, terms=[f't{i}' for i in range(13)])]),
            dict(good, interests=[interest(1, priority=0)]),
            dict(good, interests=[interest(1, priority=4)]),
            dict(good, interests=[interest(1, priority=True)]),
            dict(good, interests=[interest(1, mode='medium')]),
            dict(good, interests=[interest(1, paused=0)]),
            dict(good, interests=[interest(1, id='not-a-uuid')]),
            dict(good, interests=[dict(interest(), extra=1)]),
        ]
        for config in bad_cases:
            with self.subTest(config=config):
                with self.assertRaises(ValueError):
                    validate_preferences(config)

    def test_bounds_accept_up_to_limits(self):
        many = [interest(i, label=f'方向 {i}', terms=[f'词 {i}']) for i in range(1, 65)]
        config = validate_preferences({'interests': many, 'mix': [100, 0, 0], 'limit': 30})
        self.assertEqual(len(config['interests']), 64)
        with self.assertRaises(ValueError):
            validate_preferences({'interests': many + [interest(65, label='额外')], 'mix': [100, 0, 0], 'limit': 30})


if __name__ == '__main__':
    unittest.main()
