from datetime import date, datetime, timedelta, timezone
import re
TZ = timezone(timedelta(hours=8))

def require(ok):
    if not ok:
        raise ValueError('invalid_today')

def day_of(text):
    require(isinstance(text, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', text))
    parsed = date.fromisoformat(text)
    require(2000 <= parsed.year <= 2099)
    return parsed

def moment(text):
    require(isinstance(text, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00\+08:00', text))
    return datetime.fromisoformat(text)

def identifier(value):
    return isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,64}', value)

def validate(target, body):
    d = day_of(target)
    lo = datetime(d.year, d.month, d.day, 4, tzinfo=TZ)
    hi = lo + timedelta(days=1)
    require(type(body) is dict and set(body) == {'date','revision','coverage','slots'})
    require(body['date'] == target and identifier(body['revision']))
    require(body['coverage'] in ('complete','partial'))
    d_prev = d - timedelta(days=1)
    d_next = d + timedelta(days=1)
    years = {d_prev.year, d.year, d_next.year}
    widest_lo = datetime(d_prev.year, d_prev.month, d_prev.day, 0, 0, tzinfo=TZ)
    widest_hi = datetime(d_next.year, d_next.month, d_next.day, 23, 59, tzinfo=TZ)
    rows = body['slots']
    require(type(rows) is list and len(rows) <= 128)
    seen = set()
    for row in rows:
        require(type(row) is dict and set(row) == {'ruleId','slotId','localStartDate','title','startsAt','endsAt'})
        require(identifier(row['ruleId']) and identifier(row['slotId']))
        title = row['title']
        require(isinstance(title,str) and 1 <= len(title) <= 120 and title == title.strip())
        require(not re.search(r'[\x00-\x1f\x7f-\x9f]', title))
        start = moment(row['startsAt'])
        require(row['localStartDate'] == start.date().isoformat())
        require(start.date().year in years)
        require(widest_lo <= start <= widest_hi)
        key = row['ruleId'],row['localStartDate'],row['slotId']
        require(key not in seen)
        seen.add(key)
        if row['endsAt'] is None:
            require(lo <= start < hi)
        else:
            end = moment(row['endsAt'])
            require(start < end < start + timedelta(days=1) and start < hi and end > lo)
    return dict(body, slots=sorted(rows, key=lambda x:(x['startsAt'],x['ruleId'],x['slotId'])))
