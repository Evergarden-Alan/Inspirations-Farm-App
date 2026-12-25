from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from zoneinfo import ZoneInfo
from farm_core.store import connect, VERSION
from .paging import brief_group, due_kind, intents_for, offset_for, select_rows, stamp, token, GROUPS, INTENTS
from .projection import HEADS

TZ = ZoneInfo('Asia/Shanghai')
VIEWS = ('brief', 'all', 'today', 'saved', 'later')
SORTS = ('recent', 'deadline')
DUES = ('week', 'future', 'filled', 'long', 'unknown', 'past')

class FeedError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code

def _validate_filters(filters):
    if not isinstance(filters, dict):
        raise FeedError('invalid_input')
    view = filters.get('view', 'brief')
    if view not in VIEWS:
        raise FeedError('invalid_input')
    out = {'view': view}
    if view == 'brief':
        if 'sort' in filters:
            raise FeedError('invalid_input')
    else:
        if 'group' in filters:
            raise FeedError('invalid_input')
        sort = filters.get('sort', 'recent')
        if sort not in SORTS:
            raise FeedError('invalid_input')
        out['sort'] = sort
    if 'group' in filters:
        if filters['group'] not in GROUPS:
            raise FeedError('invalid_input')
        out['group'] = filters['group']
    if 'intent' in filters:
        if filters['intent'] not in INTENTS:
            raise FeedError('invalid_input')
        out['intent'] = filters['intent']
    if 'q' in filters:
        if not isinstance(filters['q'], str) or len(filters['q']) > 64:
            raise FeedError('invalid_input')
        q = filters['q'].strip()
        if q:
            out['q'] = q
    if 'unknownCity' in filters and type(filters['unknownCity']) is not bool:
        raise FeedError('invalid_input')
    unknown_city = bool(filters.get('unknownCity'))
    if 'city' in filters and unknown_city:
        raise FeedError('invalid_input')
    if 'city' in filters:
        if not isinstance(filters['city'], str) or not filters['city'] or len(filters['city']) > 40:
            raise FeedError('invalid_input')
        out['city'] = filters['city']
    if unknown_city:
        out['unknownCity'] = True
    if 'due' in filters:
        if filters['due'] not in DUES:
            raise FeedError('invalid_input')
        out['due'] = filters['due']
    limit = filters.get('limit', 15)
    if type(limit) is not int or not 1 <= limit <= 20:
        raise FeedError('invalid_input')
    out['limit'] = limit
    return out

def _day_of(now):
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise FeedError('invalid_input')
    return now.astimezone(TZ).date().isoformat()

def _batch(db):
    row = db.execute("SELECT run_id,seq,report_day,imported_at,status,delivery_status,coverage_ok,coverage_total,result FROM feed_run WHERE source='jobs-v1' ORDER BY seq DESC LIMIT 1").fetchone()
    if not row:
        return None
    try:
        result = json.loads(row[8]) or {}
    except (ValueError, TypeError):
        raise FeedError('unavailable')
    return {
        'runId': row[0], 'seq': str(row[1]), 'reportDay': row[2], 'importedAt': row[3],
        'status': row[4], 'delivery': row[5], 'ok': row[6], 'total': row[7],
        'observed': result.get('observed', 0), 'inserted': result.get('inserted', 0),
        'revised': result.get('revised', 0), 'reported': result.get('reported', 0),
        'issues': result.get('issues', 0),
    }

def _last_usable(db):
    row = db.execute("SELECT max(imported_at) FROM feed_run WHERE source='jobs-v1' AND status!='failed'").fetchone()
    return row[0] if row else None

def _job(row, day, intent):
    payload = json.loads(row[2])
    ev = json.loads(row[3]) if row[3] else None
    group = brief_group(row, day, intent)
    changed = None
    if row[9]:
        old = json.loads(row[9])
        if any(old[k] != payload[k] for k in ('title', 'org', 'deadlineRaw')):
            a, b = old.get('deadlineDate'), payload.get('deadlineDate')
            if a and b:
                changed = 'earlier' if b < a else 'later' if b > a else 'other'
            else:
                changed = 'other'
    return {
        'itemId': str(row[0]), 'sourceRevision': row[1], 'userRevision': row[7],
        'saved': bool(row[5]), 'readState': row[6], 'intent': intent, 'briefGroup': group,
        'title': payload['title'], 'org': payload['org'], 'city': ev.get('city') if ev else None,
        'todayMention': bool(row[8]), 'firstSeenDate': payload['firstSeenDate'],
        'deadlineKind': payload['deadlineKind'], 'deadlineDate': payload['deadlineDate'],
        'changed': changed, 'positionCount': row[12],
    }

def _snapshot(db, day, version):
    writable_schema = version >= 4
    return stamp(db, day, writable_schema=writable_schema)

def page(root, filters, now, cursor=None):
    norm = _validate_filters(filters)
    day = _day_of(now)
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            version = db.execute('PRAGMA user_version').fetchone()[0]
            snap = _snapshot(db, day, version)
            try:
                offset = offset_for(cursor, snap, norm)
            except ValueError as err:
                code = str(err)
                raise FeedError(code if code == 'snapshot_changed' else 'invalid_input') from None
            rows = db.execute(HEADS, {'day': day}).fetchall()
            if len(rows) > 10000:
                raise FeedError('unavailable')
            count = db.execute("SELECT count(*) FROM feed_item WHERE kind='job'").fetchone()[0]
            if count != len(rows):
                raise FeedError('unavailable')
            intents = intents_for(db, v4=version >= 4)
            latest = _batch(db)
            last_usable = _last_usable(db)
            counts, selected = select_rows(rows, norm, day, intents)
            today_mentions = sum(1 for r in rows if r[8])
            saved_changes = 0
            for r in rows:
                if r[5] and r[11] == day and r[9]:
                    old = json.loads(r[9]); cur = json.loads(r[2])
                    if any(old[k] != cur[k] for k in ('title', 'org', 'deadlineRaw')):
                        saved_changes += 1
        finally:
            db.execute('ROLLBACK')
    total = len(selected)
    slice_rows = selected[offset:offset + norm['limit']]
    items = [_job(row, day, intent) for row, intent, _ in slice_rows]
    next_cursor = token(snap, norm, offset + norm['limit']) if offset + norm['limit'] < total else None
    return {
        'asOfDay': day, 'snapshot': snap, 'latest': latest, 'lastUsableAt': last_usable,
        'todayMentions': today_mentions, 'savedDeadlineChanges': saved_changes,
        'briefCounts': counts, 'matched': total, 'items': items, 'next': next_cursor,
    }

def detail(root, item_id, now, snapshot=None):
    if type(item_id) is not int or not 0 < item_id < 2**63:
        raise FeedError('item_not_found')
    day = _day_of(now)
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            version = db.execute('PRAGMA user_version').fetchone()[0]
            snap = _snapshot(db, day, version)
            if snapshot is not None and snapshot != snap:
                raise FeedError('snapshot_changed')
            rows = db.execute(HEADS, {'day': day}).fetchall()
            if len(rows) > 10000:
                raise FeedError('unavailable')
            row = next((r for r in rows if r[0] == item_id), None)
            if row is None:
                raise FeedError('item_not_found')
            intents = intents_for(db, v4=version >= 4)
            intent = intents.get(item_id, 'none')
            extra = db.execute('SELECT i.source_url,i.verified_at FROM feed_item i WHERE i.item_id=?', (item_id,)).fetchone()
            positions = db.execute('''SELECT p.position_id,p.source_position_key,
                EXISTS(SELECT 1 FROM application_ref a WHERE a.position_id=p.position_id)
                FROM position p WHERE p.item_id=? ORDER BY p.position_id''', (item_id,)).fetchall()
        finally:
            db.execute('ROLLBACK')
    job = _job(row, day, intent)
    payload = json.loads(row[2])
    previous = json.loads(row[9]) if row[9] else None
    ev = json.loads(row[3]) if row[3] else None
    return {
        **job, 'asOfDay': day, 'snapshot': snap, 'sourceUrl': extra[0],
        'verifiedAt': extra[1],
        'deadlineRaw': payload.get('deadlineRaw'),
        'previousDeadlineRaw': previous.get('deadlineRaw') if previous else None,
        'changedOn': row[11] if row[9] else None,
        'evidence': None if not ev else {
            'reportDay': row[4], 'line': ev.get('line'), 'city': ev.get('city'),
            'requirement': ev.get('requirement'),
        },
        'positions': [{'positionId': p[0], 'label': p[1][len('manual:'):] if p[1].startswith('manual:') else p[1], 'hasReference': bool(p[2])} for p in positions],
    }
