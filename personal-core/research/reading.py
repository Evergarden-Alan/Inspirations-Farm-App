"""Two-track reading state and work-scoped personal mutations (B3)."""
from datetime import datetime, timezone
import json

from .evidence import validate_blocks  # noqa: F401  (re-exported for B2 wiring)

READING_ACTIONS = ('checkpoint', 'setStage', 'setLightDone', 'setOriginal', 'setFinished')
WORK_ACTIONS = ('setFlags', 'setMode', 'setLink') + READING_ACTIONS
NOTE_SLOTS = 6
NOTE_TEXT_MAX = 2000
LOCATOR_MAX = 120


def _now_iso(now):
    if isinstance(now, datetime):
        if now.tzinfo is None:
            raise ValueError('invalid_clock')
        return now.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    if isinstance(now, str):
        return now
    raise ValueError('invalid_clock')


def _base(previous):
    if previous is None:
        notes = [{'text': '', 'locator': ''} for _ in range(NOTE_SLOTS)]
        return {'stage': 0, 'light_done': False, 'original': False, 'finished': False,
                'notes': notes, 'updated': ''}
    notes = []
    for index in range(NOTE_SLOTS):
        item = previous['notes'][index] if index < len(previous.get('notes') or []) else {'text': '', 'locator': ''}
        notes.append({'text': item.get('text', ''), 'locator': item.get('locator', '')})
    return {
        'stage': int(previous.get('stage', 0)),
        'light_done': bool(previous.get('light_done', False)),
        'original': bool(previous.get('original', False)),
        'finished': bool(previous.get('finished', False)),
        'notes': notes,
        'updated': previous.get('updated', ''),
    }


def _bool(value, code='invalid_value'):
    if type(value) is not bool:
        raise ValueError(code)
    return value


def reduce_reading(previous, action, payload):
    """Pure reducer: returns a new reading state; never mutates inputs."""
    if not isinstance(payload, dict):
        raise ValueError('invalid_payload')
    state = _base(previous)
    if state['finished'] and action != 'setFinished':
        raise ValueError('state_conflict')
    if state['finished'] and action == 'setFinished' and payload.get('value') is not False:
        raise ValueError('state_conflict')
    if action == 'checkpoint':
        stage = payload.get('stage')
        if type(stage) is not int or not 1 <= stage <= 6:
            raise ValueError('invalid_stage')
        text = payload.get('text')
        locator = payload.get('locator')
        if not isinstance(text, str) or len(text) > NOTE_TEXT_MAX:
            raise ValueError('invalid_text')
        if not isinstance(locator, str) or len(locator) > LOCATOR_MAX:
            raise ValueError('invalid_locator')
        state['notes'][stage - 1] = {'text': text, 'locator': locator}
        state['stage'] = stage
    elif action == 'setStage':
        stage = payload.get('stage')
        if type(stage) is not int or not 0 <= stage <= 6:
            raise ValueError('invalid_stage')
        state['stage'] = stage
    elif action == 'setLightDone':
        state['light_done'] = _bool(payload.get('value'))
    elif action == 'setOriginal':
        state['original'] = _bool(payload.get('value'))
    elif action == 'setFinished':
        value = _bool(payload.get('value'))
        if value and not (state['original'] and state['stage'] == 6):
            raise ValueError('state_conflict')
        state['finished'] = value
    else:
        raise ValueError('unknown_action')
    if state['finished'] and not (state['original'] and state['stage'] == 6):
        raise ValueError('state_conflict')
    return state


def _load_read(db, vid):
    row = db.execute(
        'SELECT stage,light_done,original,finished,notes_json,updated FROM rs_read WHERE vid=?',
        (vid,)).fetchone()
    if row is None:
        return None
    return {
        'stage': row[0], 'light_done': bool(row[1]), 'original': bool(row[2]),
        'finished': bool(row[3]), 'notes': json.loads(row[4]), 'updated': row[5],
    }


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _save_read(db, vid, state, now):
    notes = _canonical([{'text': n['text'], 'locator': n['locator']} for n in state['notes']])
    db.execute(
        '''INSERT INTO rs_read(vid,stage,light_done,original,finished,notes_json,updated)
           VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(vid) DO UPDATE SET stage=excluded.stage, light_done=excluded.light_done,
             original=excluded.original, finished=excluded.finished,
             notes_json=excluded.notes_json, updated=excluded.updated''',
        (vid, state['stage'], int(state['light_done']), int(state['original']),
         int(state['finished']), notes, now))


def _work(db, wid):
    return db.execute('SELECT wid,kind FROM rs_work WHERE wid=?', (wid,)).fetchone()


def _owns(db, wid, vid):
    return db.execute('SELECT 1 FROM rs_version WHERE vid=? AND wid=?', (vid, wid)).fetchone() is not None


def _library(db, wid):
    return db.execute('SELECT rev,saved,later,mode FROM rs_library WHERE wid=?', (wid,)).fetchone()


def _bump_library(db, wid, rev, *, saved=None, later=None, mode='keep'):
    row = _library(db, wid)
    if row is None:
        db.execute('INSERT INTO rs_library(wid,rev,saved,later,mode) VALUES(?,?,?,?,?)',
                   (wid, rev, 0, 0, None))
        row = (rev, 0, 0, None)
    next_saved = row[1] if saved is None else int(saved)
    next_later = row[2] if later is None else int(later)
    next_mode = row[3] if mode == 'keep' else mode
    if db.execute(
            'UPDATE rs_library SET rev=?,saved=?,later=?,mode=? WHERE wid=? AND rev=?',
            (rev, next_saved, next_later, next_mode, wid, row[0])).rowcount != 1:
        raise ValueError('revision_conflict')


def apply_work(db, cmd, rev, now):
    """Apply one work-scoped personal mutation; caller already checked receipt/CAS."""
    if not db.in_transaction:
        raise RuntimeError('transaction_required')
    action = cmd['action']
    payload = cmd['payload']
    wid = cmd['target'].split(':', 1)[1]
    work = _work(db, wid)
    if work is None:
        raise ValueError('not_found')
    kind = work[1]
    if action in ('setFlags', 'setMode'):
        if action == 'setFlags':
            _bump_library(db, wid, rev, saved=payload['saved'], later=payload['later'])
        else:
            if kind == 'news' and payload['mode'] is not None:
                raise ValueError('state_conflict')
            _bump_library(db, wid, rev, mode=payload['mode'])
        return
    if action == 'setLink':
        if not _owns(db, wid, payload['vid']):
            raise ValueError('not_found')
        if db.execute('SELECT 1 FROM rs_object WHERE oid=?', (payload['oid'],)).fetchone() is None:
            raise ValueError('not_found')
        _bump_library(db, wid, rev)
        if payload['linked']:
            db.execute('INSERT OR IGNORE INTO rs_link(vid,oid) VALUES(?,?)',
                       (payload['vid'], payload['oid']))
        else:
            db.execute('DELETE FROM rs_link WHERE vid=? AND oid=?',
                       (payload['vid'], payload['oid']))
        return
    if action in READING_ACTIONS:
        vid = payload['vid']
        if not _owns(db, wid, vid):
            raise ValueError('not_found')
        if kind == 'news':
            raise ValueError('state_conflict')
        previous = _load_read(db, vid)
        state = reduce_reading(previous, action, payload)
        _bump_library(db, wid, rev)
        _save_read(db, vid, state, _now_iso(now))
        return
    raise ValueError('unknown_action')
