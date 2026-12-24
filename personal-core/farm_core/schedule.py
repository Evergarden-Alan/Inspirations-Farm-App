from datetime import datetime, timedelta
from .today import TZ, day_of, validate

def expand(target, versions, exceptions):
    day=day_of(target)
    lo=datetime(day.year,day.month,day.day,4,tzinfo=TZ)
    hi=lo+timedelta(days=1)
    out=[]
    for shift in (-1,0,1):
        local=day+timedelta(days=shift)
        ds=local.isoformat()
        active={}
        for r in versions:
            if r['effectiveFrom']>ds:
                continue
            old=active.get(r['ruleId'])
            if old is None or (r['effectiveFrom'],r['ruleVersion'])>(old['effectiveFrom'],old['ruleVersion']):
                active[r['ruleId']]=r
        for rid,r in active.items():
            if not r['enabled'] or local.isoweekday() not in r['weekdays']:
                continue
            if r['effectiveUntil'] is not None and ds>r['effectiveUntil']:
                continue
            for raw in r['slots']:
                key=rid,ds,raw['slotId']
                ex=exceptions.get(key)
                if ex and ex['action']=='cancel':
                    continue
                if ex and (ex['action']!='override' or ex['slot']['slotId']!=raw['slotId']):
                    raise ValueError('invalid_exception')
                slot=ex['slot'] if ex else raw
                start=datetime.fromisoformat(ds+'T'+slot['start']+':00+08:00')
                end=None
                if slot['end'] is not None:
                    end=datetime.fromisoformat(ds+'T'+slot['end']+':00+08:00')+timedelta(days=slot['endDayOffset'])
                if not (lo<=start<hi if end is None else start<hi and end>lo):
                    continue
                out.append(dict(ruleId=rid,slotId=raw['slotId'],localStartDate=ds,title=slot['title'],
                                startsAt=start.isoformat(),endsAt=end.isoformat() if end else None))
    return validate(target,dict(date=target,revision='preview',coverage='complete',slots=out))['slots']
