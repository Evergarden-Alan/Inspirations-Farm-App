import unittest
from farm_core.schedule import expand

RULE=dict(ruleId='r',ruleVersion=1,name='合成',enabled=True,timezone='Asia/Shanghai',
          effectiveFrom='2026-12-01',effectiveUntil=None,weekdays=[3,4,5],slots=[])

def slot(key, start, end=None, offset=0):
    return dict(slotId=key,title='合成节点',start=start,end=end,endDayOffset=offset)

class Schedule(unittest.TestCase):
    def test_edges_and_cancel(self):
        rule=dict(RULE, slots=[slot('point','04:00'),slot('early','01:00'),slot('left','02:00','04:00')])
        rows=expand('2026-12-24',[rule],{})
        self.assertEqual([(r['localStartDate'],r['slotId']) for r in rows],
                         [('2026-12-24','point'),('2026-12-25','early'),('2026-12-25','left')])
        off={('r','2026-12-24','point'):{'action':'cancel'}}
        self.assertEqual(len(expand('2026-12-24',[rule],off)),2)
        self.assertTrue(any(r['slotId']=='point' for r in expand('2026-12-31',[rule],off)))

    def test_overlap_keeps_original_identity(self):
        rule=dict(RULE,weekdays=[3],slots=[slot('late','23:50','04:10',1)])
        a=expand('2026-12-23',[rule],{})
        b=expand('2026-12-24',[rule],{})
        self.assertEqual(len(a),1); self.assertEqual(a,b)
        self.assertEqual(a[0]['localStartDate'],'2026-12-23')
        ex={('r','2026-12-23','late'):{'action':'override','slot':slot('late','23:00','04:00',1)}}
        self.assertEqual(expand('2026-12-24',[rule],ex),[])

    def test_version_and_end(self):
        a=dict(RULE,slots=[slot('m','10:00')],effectiveUntil='2026-12-24')
        b=dict(a,effectiveFrom='2026-12-25',effectiveUntil=None,ruleVersion=2,enabled=False)
        self.assertEqual(len(expand('2026-12-24',[b,a],{})),1)
        self.assertEqual(expand('2026-12-25',[a,b],{}),[])

    def test_instance_table_full(self):
        d = '2026-12-24'  # Thursday
        def rows(weekday, key, start, end=None, offset=0, day=d):
            rule = dict(RULE, weekdays=[weekday], slots=[slot(key, start, end, offset)])
            return expand(day, [rule], {})

        # Wed 23:50 -> Thu 04:10 shown on Thursday
        r = rows(3, 'wed-late', '23:50', '04:10', 1)
        self.assertEqual([(x['localStartDate'], x['startsAt'], x['endsAt']) for x in r],
                         [('2026-12-23', '2026-12-23T23:50:00+08:00', '2026-12-24T04:10:00+08:00')])
        # Thu 02:30 -> 04:00 ends at the left edge, so not shown on Thursday
        self.assertEqual(rows(4, 'thu-early', '02:30', '04:00'), [])
        # Thu 04:00 point shown
        self.assertEqual([x['slotId'] for x in rows(4, 'thu-four', '04:00')], ['thu-four'])
        # Fri 01:00 point shown on Thursday
        r = rows(5, 'fri-one', '01:00')
        self.assertEqual([(x['localStartDate'], x['startsAt']) for x in r],
                         [('2026-12-25', '2026-12-25T01:00:00+08:00')])
        # Fri 03:50 -> 04:10 shown on Thursday and Friday with same key
        a = rows(5, 'fri-late', '03:50', '04:10', 0)
        b = rows(5, 'fri-late', '03:50', '04:10', 0, '2026-12-25')
        self.assertEqual(len(a), 1)
        self.assertEqual(a, b)
        self.assertEqual(a[0]['localStartDate'], '2026-12-25')
        # Fri 04:00 point absent on Thursday, present on Friday
        self.assertEqual(rows(5, 'fri-four', '04:00'), [])
        self.assertEqual([x['slotId'] for x in rows(5, 'fri-four', '04:00', day='2026-12-25')], ['fri-four'])

    def test_exception_does_not_pollute_next_week_and_same_title_diff_ids(self):
        rule=dict(RULE,weekdays=[4],slots=[slot('a','10:00')])
        rule2=dict(RULE,ruleId='r2',weekdays=[4],slots=[slot('a','10:00')])
        ex={('r','2026-12-24','a'):{'action':'cancel'}}
        rows=expand('2026-12-24',[rule,rule2],ex)
        self.assertEqual([r['ruleId'] for r in rows],['r2'])
        next_week=expand('2026-12-31',[rule,rule2],ex)
        self.assertEqual([r['ruleId'] for r in next_week],['r','r2'])

    def test_effective_range_and_leap_day(self):
        rule=dict(RULE,weekdays=[1,2,3,4,5,6,7],effectiveFrom='2028-02-28',effectiveUntil='2028-02-29',slots=[slot('d','10:00')])
        self.assertEqual(len(expand('2028-02-28',[rule],{})),1)
        self.assertEqual(len(expand('2028-02-29',[rule],{})),1)
        self.assertEqual(expand('2028-03-01',[rule],{}),[])

    def test_input_immutable_and_override_requires_same_slot(self):
        rule=dict(RULE,weekdays=[4],slots=[slot('a','10:00')])
        import json
        before=json.dumps([rule],sort_keys=True)
        expand('2026-12-24',[rule],{})
        self.assertEqual(json.dumps([rule],sort_keys=True),before)
        bad={('r','2026-12-24','a'):{'action':'override','slot':slot('b','10:00')}}
        with self.assertRaises(ValueError):
            expand('2026-12-24',[rule],bad)
