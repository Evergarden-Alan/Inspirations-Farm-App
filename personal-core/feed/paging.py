import base64
import json
from datetime import date
from unicodedata import normalize
from .batch import encode, sha


def stamp(db, day, *, writable_schema):
    feed = db.execute("SELECT coalesce(max(seq),0) FROM feed_run WHERE source='jobs-v1'").fetchone()[0]
    user = db.execute('SELECT coalesce(max(seq),0) FROM feed_receipt').fetchone()[0] if writable_schema else 0
    return sha(encode(['discover-brief-v1', day, feed, user]).encode())


def token(snapshot, filters, offset):
    raw = encode([snapshot, sha(encode(filters).encode()), offset]).encode()
    return base64.urlsafe_b64encode(raw).decode()


def offset_for(cursor, snapshot, filters):
    if cursor is None:
        return 0
    try:
        if not 0 < len(cursor) <= 512:
            raise ValueError('size')
        s, h, n = json.loads(base64.b64decode(cursor, altchars=b'-_', validate=True).decode())
        if type(n) is not int or not 0 < n <= 10000 or type(s) is not str or type(h) is not str:
            raise ValueError('shape')
        if token(s, filters, n) != cursor:
            raise ValueError('query')
    except (TypeError, ValueError, RecursionError):
        raise ValueError('invalid') from None
    if s != snapshot:
        raise ValueError('snapshot_changed')
    return n


def due_kind(payload, day):
    if payload['deadlineKind'] != 'date':
        return {'long_term': 'long', 'until_filled': 'filled', 'unknown': 'unknown'}[payload['deadlineKind']]
    diff = (date.fromisoformat(payload['deadlineDate']) - date.fromisoformat(day)).days
    return 'past' if diff < 0 else 'week' if diff < 7 else 'future'


def fold(text):
    return normalize('NFC', text.strip()).casefold()


GROUPS = ('due', 'changed', 'fresh', 'later')
INTENTS = ('none', 'interested', 'investigate', 'intend_apply', 'not_now')


def intents_for(db, *, v4):
    if not v4:
        return {}
    data = dict(db.execute('SELECT item_id,intent FROM feed_intent LIMIT 10001'))
    if len(data) > 10000 or any(v not in INTENTS[1:] for v in data.values()):
        raise ValueError('bad_intents')
    return data


def brief_group(row, day, intent):
    if intent == 'not_now':
        return None
    tracked = bool(row[5]) or intent in INTENTS[1:4]
    payload = json.loads(row[2])
    if tracked and due_kind(payload, day) == 'week':
        return 'due'
    if tracked and row[9] and row[11] == day:
        old = json.loads(row[9])
        if any(old[k] != payload[k] for k in ('title', 'org', 'deadlineRaw')):
            return 'changed'
    if payload['firstSeenDate'] == day:
        return 'fresh'
    return 'later' if row[6] == 'later' else None


def matches(row, filters, day):
    payload = json.loads(row[2])
    ev = json.loads(row[3]) if row[3] else {}
    city = ev.get('city')
    if filters.get('unknownCity') and city is not None:
        return False
    if filters.get('city') and city != filters['city']:
        return False
    if filters.get('due') and due_kind(payload, day) != filters['due']:
        return False
    if not {'brief': True, 'all': True, 'today': bool(row[8]), 'saved': bool(row[5]), 'later': row[6] == 'later'}[filters['view']]:
        return False
    needle = fold(filters.get('q', ''))
    return any(needle in fold(v) for v in (payload['title'], payload['org'], ev.get('requirement') or ''))


def sort_key(row, order, day):
    tail = (-max(row[10], row[13] or 0), -row[0])
    if order == 'recent':
        return tail
    raw = json.loads(row[2])['deadlineDate']
    if not raw:
        return (1, 0, *tail)
    ordinal = date.fromisoformat(raw).toordinal()
    return (0, ordinal, *tail) if raw >= day else (2, -ordinal, *tail)


def select_rows(rows, filters, day, intents):
    brief = filters['view'] == 'brief'
    counts = dict.fromkeys(GROUPS, 0) if brief else None
    selected = []
    for row in rows:
        intent = intents.get(row[0], 'none')
        if filters.get('intent', intent) != intent or not matches(row, filters, day):
            continue
        group = brief_group(row, day, intent)
        if brief:
            if not group:
                continue
            counts[group] += 1
            if filters.get('group', group) != group:
                continue
            key = (GROUPS.index(group), *sort_key(row, 'deadline' if group == 'due' else 'recent', day))
        else:
            key = sort_key(row, filters.get('sort', 'recent'), day)
        selected.append((key, row, intent, group))
    selected.sort(key=lambda x: x[0])
    return counts, [(r, i, g) for _, r, i, g in selected]
