"""Read-only research projections, paging and receipts (E1)."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json

from farm_core.store import connect
from .issue import TZ, _load_internal, _notice_rows
from .paging import canonical, digest, offset_for, token
from .policy import DEFAULT_CONFIG
from .preferences import read_preferences
from .repository import _current_version, _edition_rank

VIEWS = ('brief', 'active', 'later', 'saved', 'linked')
DEFAULT_LIMIT = 10
MAX_LIMIT = 30
MAX_RESPONSE = 524288


class ResearchError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _parse_utc(value):
    try:
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _day(now):
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise ResearchError('invalid_input')
    return now.astimezone(TZ).date().isoformat()


def _validate_filters(filters):
    if not isinstance(filters, dict):
        raise ResearchError('invalid_input')
    allowed = {'view', 'oid', 'limit'}
    if set(filters) - allowed:
        raise ResearchError('invalid_input')
    view = filters.get('view', 'brief')
    if view not in VIEWS:
        raise ResearchError('invalid_input')
    out = {'view': view}
    if view == 'linked':
        oid = filters.get('oid')
        if not isinstance(oid, str) or not oid:
            raise ResearchError('invalid_input')
        out['oid'] = oid
    elif 'oid' in filters:
        raise ResearchError('invalid_input')
    limit = filters.get('limit', DEFAULT_LIMIT)
    if type(limit) is not int or not 1 <= limit <= MAX_LIMIT:
        raise ResearchError('invalid_input')
    out['limit'] = limit
    return out


def _snapshot(db, day):
    """Content-free fingerprint over global data and Shanghai day (filters bound by cursor)."""
    source = {
        'day': day,
        'issue': [list(r) for r in db.execute(
            'SELECT iid,day,seq,pref_rev,created FROM rs_issue ORDER BY iid')],
        'cards': [list(r) for r in db.execute(
            'SELECT iid,wid,vid,pos,reason,mode,guide_json FROM rs_card ORDER BY iid,pos')],
        'runs': [list(r) for r in db.execute(
            'SELECT rid,source,status,digest,ended FROM rs_run ORDER BY rid')],
        'pref': [list(r) for r in db.execute('SELECT rev,created FROM rs_pref ORDER BY rev')],
        'versions': [list(r) for r in db.execute(
            'SELECT vid,wid,edition,revision,level,status,digest FROM rs_version ORDER BY vid')],
        'works': [list(r) for r in db.execute('SELECT wid,kind FROM rs_work ORDER BY wid')],
        'relations': [list(r) for r in db.execute(
            'SELECT src,dst,kind,basis FROM rs_relation ORDER BY src,dst,kind')],
        'library': [list(r) for r in db.execute(
            'SELECT wid,rev,saved,later,mode FROM rs_library ORDER BY wid')],
        'read': [list(r) for r in db.execute(
            'SELECT vid,stage,light_done,original,finished,updated FROM rs_read ORDER BY vid')],
        'links': [list(r) for r in db.execute('SELECT vid,oid FROM rs_link ORDER BY vid,oid')],
        'objects': [list(r) for r in db.execute('SELECT oid,kind,label,rev FROM rs_object ORDER BY oid')],
        'receipt': db.execute('SELECT coalesce(max(seq),0) FROM rs_receipt').fetchone()[0],
    }
    return digest(source)


def _latest(db, day):
    runs = []
    for rid, source, status, digest_, ended in db.execute(
            'SELECT rid,source,status,digest,ended FROM rs_run ORDER BY rid').fetchall():
        stamp = _parse_utc(ended)
        if stamp is None:
            continue
        run_day = stamp.astimezone(TZ).date().isoformat()
        if run_day <= day:
            runs.append((run_day, rid, source, status))
    if not runs:
        return None
    latest_day = max(row[0] for row in runs)
    rows = [row for row in runs if row[0] == latest_day]
    if all(row[3] == 'ok' for row in rows):
        status = 'ok'
    elif all(row[3] == 'failed' for row in rows):
        status = 'failed'
    else:
        status = 'partial'
    reports = {}
    for rid, report_json in db.execute('SELECT rid,report_json FROM rs_run').fetchall():
        if rid in {row[1] for row in rows}:
            try:
                report = json.loads(report_json) or {}
            except (TypeError, ValueError):
                report = {}
            reports[rid] = report
    sources = []
    for _day_value, rid, source, run_status in sorted(rows, key=lambda r: (r[2], r[1])):
        report = reports.get(rid, {})
        sources.append({
            'source': source, 'status': run_status,
            'accepted': int(report.get('accepted', 0) or 0),
            'rejected': int(report.get('rejected', 0) or 0),
        })
    return {'day': latest_day, 'status': status, 'sources': sources}


def _issue_rows(db, day):
    rows = db.execute(
        'SELECT iid,day,seq,pref_rev,created,manifest_json FROM rs_issue WHERE day <= ? '
        'ORDER BY day DESC, seq DESC', (day,)).fetchall()
    return rows


def _last_usable(rows):
    for iid, issue_day, seq, _pref_rev, _created, manifest_json in rows:
        try:
            manifest = json.loads(manifest_json) or {}
        except (TypeError, ValueError):
            continue
        if manifest.get('status') in ('ok', 'partial'):
            return {'iid': iid, 'day': issue_day, 'seq': seq}
    return None


def _display_issue(rows, day):
    for row in rows:
        if row[1] == day:
            return {'iid': row[0], 'day': row[1], 'seq': row[2]}
    usable = _last_usable(rows)
    if usable is None:
        return None
    return {'iid': usable['iid'], 'day': usable['day'], 'seq': usable['seq']}


def _work_state(db, wid, wid_notices, wid_retracted):
    library = db.execute(
        'SELECT rev,saved,later,mode FROM rs_library WHERE wid=?', (wid,)).fetchone()
    return {
        'revision': library[0] if library else 0,
        'saved': bool(library[1]) if library else False,
        'later': bool(library[2]) if library else False,
        'mode': library[3] if library else None,
    }


def _reading_for(db, vid):
    row = db.execute(
        'SELECT stage,light_done,original,finished,notes_json FROM rs_read WHERE vid=?', (vid,)).fetchone()
    if row is None:
        return {'vid': vid, 'stage': 0, 'lightDone': False, 'original': False,
                'finished': False, 'notes': [{'text': '', 'locator': ''} for _ in range(6)]}
    notes = json.loads(row[4])
    while len(notes) < 6:
        notes.append({'text': '', 'locator': ''})
    return {'vid': vid, 'stage': row[0], 'lightDone': bool(row[1]), 'original': bool(row[2]),
            'finished': bool(row[3]), 'notes': notes[:6]}


def _version_payload(row):
    return json.loads(row[6]) if row[6] else {}


def _edition_display(db):
    """Latest revision rights per (wid, edition); older revisions follow it."""
    latest = {}
    for wid, edition, revision, payload_json in db.execute(
            'SELECT wid,edition,revision,payload_json FROM rs_version '
            'ORDER BY wid,edition,revision,vid'):
        try:
            payload = json.loads(payload_json) if payload_json else {}
        except (TypeError, ValueError):
            payload = {}
        allowed = (payload.get('rights') or {}).get('display') is True
        latest[(wid, edition)] = allowed
    return latest


def _display_allowed(version, edition_display):
    wid, edition = version[1], version[2]
    return edition_display.get((wid, edition), True)


def _card_for(db, *, wid=None, vid=None, iid=None):
    if iid is not None:
        row = db.execute(
            'SELECT c.iid,c.mode,c.reason,c.guide_json,c.vid FROM rs_card c '
            'JOIN rs_issue i ON i.iid=c.iid WHERE c.iid=? AND c.wid=?',
            (iid, wid)).fetchone()
        return row
    if vid is not None:
        row = db.execute(
            'SELECT c.iid,c.mode,c.reason,c.guide_json,c.vid FROM rs_card c '
            'JOIN rs_issue i ON i.iid=c.iid WHERE c.wid=? AND c.vid=? '
            'ORDER BY i.day DESC, i.seq DESC, i.iid DESC LIMIT 1', (wid, vid)).fetchone()
        return row
    return db.execute(
        'SELECT c.iid,c.mode,c.reason,c.guide_json,c.vid FROM rs_card c '
        'JOIN rs_issue i ON i.iid=c.iid WHERE c.wid=? '
        'ORDER BY i.day DESC, i.seq DESC, i.iid DESC LIMIT 1', (wid,)).fetchone()


def _item_base(db, wid, vid, reason, why, wid_notices, wid_retracted, *,
               frozen_mode=None, edition_display=None):
    version = db.execute(
        'SELECT vid,wid,edition,revision,level,status,payload_json,digest FROM rs_version WHERE vid=?',
        (vid,)).fetchone()
    if version is None:
        return None
    payload = _version_payload(version)
    display = (payload.get('rights', {}).get('display') is True
               and (edition_display is None or _display_allowed(version, edition_display)))
    withdrawn = wid in wid_retracted
    status = 'withdrawn' if withdrawn else version[5]
    library = _work_state(db, wid, wid_notices, wid_retracted)
    reading = _reading_for(db, vid)
    is_news = payload.get('type') == 'news'
    if is_news:
        mode = 'news'
    elif library['mode'] is not None:
        mode = library['mode']
    elif frozen_mode in ('deep', 'light'):
        mode = frozen_mode
    else:
        mode = 'light'
    item = {
        'wid': wid, 'vid': vid, 'title': payload.get('title') if display and not withdrawn else '',
        'type': payload.get('type'), 'level': version[4], 'status': status,
        'mode': mode,
        'reason': reason if display and not withdrawn else None,
        'why': why if display and not withdrawn else None,
        'saved': library['saved'], 'later': library['later'],
        'stage': reading['stage'], 'finished': reading['finished'],
        'revision': library['revision'],
    }
    return item, version, payload, display, withdrawn


def _version_display_ok(version, edition_display):
    payload = _version_payload(version)
    return (payload.get('rights', {}).get('display') is True
            and _display_allowed(version, edition_display))


def page(root, filters, now, cursor=None):
    norm = _validate_filters(filters)
    day = _day(now)
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            snap = _snapshot(db, day)
            try:
                offset = offset_for(cursor, snap, norm)
            except ValueError as err:
                raise ResearchError(str(err)) from None
            latest = _latest(db, day)
            issues = _issue_rows(db, day)
            last_usable = _last_usable(issues)
            display = _display_issue(issues, day)
            notices = _notice_rows(db)
            retracted = {wid for wid, rows in notices.items()
                         if any(n['kind'] == 'retraction' for n in rows)}
            edition_display = _edition_display(db)
            items = []
            if norm['view'] == 'brief':
                if display is not None:
                    cards = db.execute(
                        'SELECT iid,wid,vid,pos,reason,mode,guide_json FROM rs_card WHERE iid=? '
                        'ORDER BY pos,wid', (display['iid'],)).fetchall()
                    for _iid, wid, vid, _pos, reason, card_mode, guide_json in cards:
                        result = _item_base(db, wid, vid, reason, json.loads(guide_json),
                                            notices, retracted, frozen_mode=card_mode,
                                            edition_display=edition_display)
                        if result is None:
                            continue
                        items.append(result[0])
            elif norm['view'] == 'active':
                # Only real started, unfinished reading bookmarks belong here.
                rows = db.execute(
                    'SELECT v.vid,v.wid,v.edition,v.revision,v.level,v.status,v.payload_json,v.digest,'
                    'r.updated FROM rs_read r JOIN rs_version v ON v.vid=r.vid '
                    'WHERE r.stage BETWEEN 1 AND 6 AND r.finished=0 '
                    'ORDER BY r.updated DESC, r.vid').fetchall()
                for row in rows:
                    vid, wid = row[0], row[1]
                    cards = _card_for(db, wid=wid, vid=vid)
                    reason = cards[2] if cards else None
                    why = json.loads(cards[3]) if cards else None
                    frozen_mode = cards[1] if cards else None
                    version_row = (row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7])
                    result = _item_base(db, wid, vid, reason, why, notices, retracted,
                                        frozen_mode=frozen_mode, edition_display=edition_display)
                    if result is None:
                        continue
                    items.append(result[0])
            else:
                # Per-work views: one item per work, sorted by stable wid.
                works = db.execute('SELECT wid,kind FROM rs_work ORDER BY wid').fetchall()
                for wid, _kind in works:
                    if norm['view'] == 'saved':
                        lib = db.execute('SELECT saved FROM rs_library WHERE wid=?', (wid,)).fetchone()
                        if not lib or not lib[0]:
                            continue
                    if norm['view'] == 'later':
                        lib = db.execute('SELECT later FROM rs_library WHERE wid=?', (wid,)).fetchone()
                        if not lib or not lib[0]:
                            continue
                    if norm['view'] == 'linked':
                        linked = db.execute(
                            'SELECT l.vid FROM rs_link l JOIN rs_version v ON v.vid=l.vid '
                            'WHERE l.oid=? AND v.wid=? ORDER BY l.vid LIMIT 1',
                            (norm['oid'], wid)).fetchone()
                        if linked is None:
                            continue
                        vid = linked[0]
                        cards = _card_for(db, wid=wid, vid=vid)
                        reason = cards[2] if cards else None
                        why = json.loads(cards[3]) if cards else None
                        frozen_mode = cards[1] if cards else None
                        result = _item_base(db, wid, vid, reason, why, notices, retracted,
                                            frozen_mode=frozen_mode, edition_display=edition_display)
                        if result is None:
                            continue
                        items.append(result[0])
                        continue
                    current = _current_version(db, wid)
                    if current is None:
                        continue
                    cards = _card_for(db, wid=wid, vid=current[0])
                    reason = cards[2] if cards else None
                    why = json.loads(cards[3]) if cards else None
                    frozen_mode = cards[1] if cards else None
                    result = _item_base(db, wid, current[0], reason, why, notices, retracted,
                                        frozen_mode=frozen_mode, edition_display=edition_display)
                    if result is None:
                        continue
                    items.append(result[0])
            total = len(items)
            selected = items[offset:offset + norm['limit']]
            next_cursor = token(snap, norm, offset + norm['limit']) if offset + norm['limit'] < total else None
        finally:
            db.execute('ROLLBACK')
    return {
        'snapshot': snap, 'latest': latest, 'lastUsable': {'iid': last_usable['iid'], 'day': last_usable['day']} if last_usable else None,
        'issue': display, 'items': selected, 'next': next_cursor,
    }


def detail(root, wid, vid=None, iid=None, snapshot=None, now=None):
    if not isinstance(wid, str) or not wid:
        raise ResearchError('invalid_input')
    if snapshot is not None:
        if not isinstance(snapshot, str) or len(snapshot) != 64 or any(c not in '0123456789abcdef' for c in snapshot):
            raise ResearchError('invalid_input')
        if now is None:
            raise ResearchError('invalid_input')
    day = _day(now) if now is not None else None
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            if snapshot is not None:
                if _snapshot(db, day) != snapshot:
                    raise ResearchError('snapshot_changed')
            work = db.execute('SELECT wid,kind FROM rs_work WHERE wid=?', (wid,)).fetchone()
            if work is None:
                raise ResearchError('not_found')
            versions = db.execute(
                'SELECT vid,wid,edition,revision,level,status,payload_json,digest FROM rs_version '
                'WHERE wid=? ORDER BY edition, revision, vid', (wid,)).fetchall()
            if not versions:
                raise ResearchError('not_found')
            card_row = None
            if iid is not None:
                if not db.execute('SELECT 1 FROM rs_issue WHERE iid=?', (iid,)).fetchone():
                    raise ResearchError('not_found')
                card_row = _card_for(db, wid=wid, iid=iid)
                if card_row is None:
                    raise ResearchError('not_found')
                if vid is None:
                    vid = card_row[4]
            if vid is not None:
                chosen = next((row for row in versions if row[0] == vid), None)
                if chosen is None:
                    raise ResearchError('not_found')
            else:
                row = _current_version(db, wid)
                chosen = next((r for r in versions if r[0] == row[0]), None) if row else None
                if chosen is None:
                    raise ResearchError('not_found')
            if card_row is None:
                card_row = _card_for(db, wid=wid, vid=chosen[0])
            notices = _notice_rows(db)
            retracted = any(n['kind'] == 'retraction' for n in notices.get(wid, []))
            payload = _version_payload(chosen)
            edition_display = _edition_display(db)
            display = (payload.get('rights', {}).get('display') is True
                       and _display_allowed(chosen, edition_display))
            if retracted:
                status = 'withdrawn'
            else:
                status = chosen[5]
            card = None
            if card_row is not None and display and not retracted:
                card = {'iid': card_row[0], 'mode': card_row[1], 'reason': card_row[2],
                        'guide': json.loads(card_row[3])}
            library = _work_state(db, wid, notices, {wid: retracted})
            links = db.execute(
                'SELECT o.oid,o.kind,o.label,o.rev FROM rs_link l JOIN rs_object o ON o.oid=l.oid '
                'WHERE l.vid=? ORDER BY o.oid', (chosen[0],)).fetchall()
            reading = _reading_for(db, chosen[0])
        finally:
            db.execute('ROLLBACK')
    return {
        'work': {'wid': work[0], 'kind': work[1]},
        'versions': [{'vid': r[0], 'edition': r[2], 'revision': r[3], 'level': r[4], 'status': r[5]}
                     for r in versions],
        'current': {
            'vid': chosen[0], 'edition': chosen[2], 'revision': chosen[3], 'level': chosen[4],
            'status': status, 'payload': payload if (display and not retracted) else None,
        },
        'card': card,
        'library': {'revision': library['revision'], 'saved': library['saved'],
                    'later': library['later'], 'mode': library['mode']},
        'reading': reading,
        'links': [{'oid': r[0], 'kind': r[1], 'label': r[2], 'revision': r[3]} for r in links],
    }


def preferences(root):
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            rev, config = read_preferences(db)
        finally:
            db.execute('ROLLBACK')
    return {'revision': rev or 0, 'config': config}


def objects(root, cursor=None):
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            snap = digest({'objects': [list(r) for r in db.execute(
                'SELECT oid,kind,label,rev FROM rs_object ORDER BY oid')]})
            filters = {'view': 'objects'}
            try:
                offset = offset_for(cursor, snap, filters)
            except ValueError as err:
                raise ResearchError(str(err)) from None
            rows = db.execute('SELECT oid,kind,label,rev FROM rs_object ORDER BY oid').fetchall()
        finally:
            db.execute('ROLLBACK')
    limit = 30
    slice_rows = rows[offset:offset + limit]
    items = [{'oid': r[0], 'kind': r[1], 'label': r[2], 'revision': r[3]} for r in slice_rows]
    next_cursor = token(snap, filters, offset + limit) if offset + limit < len(rows) else None
    return {'items': items, 'next': next_cursor}


def receipt(root, operation_id):
    if not isinstance(operation_id, str) or not operation_id:
        raise ResearchError('invalid_input')
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            row = db.execute('SELECT result_json FROM rs_receipt WHERE operation_id=?',
                             (operation_id,)).fetchone()
        finally:
            db.execute('ROLLBACK')
    if row is None:
        raise ResearchError('receipt_unknown')
    return json.loads(row[0])
