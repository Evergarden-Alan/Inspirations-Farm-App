"""Personal research commands: validated JSON, receipts, CAS (B2)."""
from datetime import datetime, timezone
import hashlib
import json
import re
import unicodedata
from uuid import UUID

from . import reading
from .preferences import validate_config

TOP_KEYS = {'operationId', 'target', 'expectedRevision', 'action', 'payload'}
_UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
_ACTIONS = {
    'preferences': {'replacePreferences'},
    'object': {'createObject', 'renameObject'},
    'work': set(reading.WORK_ACTIONS),
}


def _is_uuid(value):
    if not isinstance(value, str) or not _UUID_RE.match(value):
        return False
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def _text(value, low, high, code):
    if not isinstance(value, str):
        raise ValueError(code)
    value = unicodedata.normalize('NFC', value.strip())
    if not (low <= len(value) <= high) or any(unicodedata.category(c)[0] == 'C' for c in value):
        raise ValueError(code)
    return value


def _int(value, low, high, code):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(code)
    return value


def _parse_target(raw):
    if not isinstance(raw, str):
        raise ValueError('invalid_target')
    if raw == 'preferences':
        return 'preferences', None
    if raw.startswith('object:'):
        rest = raw[len('object:'):]
        if not _is_uuid(rest):
            raise ValueError('invalid_target')
        return 'object', rest
    if raw.startswith('work:'):
        rest = raw[len('work:'):]
        if not _is_uuid(rest):
            raise ValueError('invalid_target')
        return 'work', rest
    raise ValueError('invalid_target')


def parse_command(data):
    """Validate a strict 31 command JSON document; returns a normalized copy."""
    if not isinstance(data, dict) or set(data) != TOP_KEYS:
        raise ValueError('invalid_command')
    operation_id = data['operationId']
    if not _is_uuid(operation_id):
        raise ValueError('invalid_operation')
    family, ident = _parse_target(data['target'])
    action = data['action']
    if not isinstance(action, str) or action not in _ACTIONS[family]:
        raise ValueError('unknown_action')
    expected = _int(data['expectedRevision'], 0, 2**53, 'invalid_revision')
    payload = data['payload']
    if not isinstance(payload, dict):
        raise ValueError('invalid_payload')
    if family == 'preferences':
        if set(payload) != {'config'} or not isinstance(payload['config'], dict):
            raise ValueError('invalid_payload')
        clean = {'config': validate_config(payload['config'])}
    elif family == 'object':
        if action == 'createObject':
            if set(payload) != {'kind', 'label'} or payload['kind'] not in ('topic', 'question'):
                raise ValueError('invalid_payload')
            clean = {'kind': payload['kind'], 'label': _text(payload['label'], 1, 120, 'invalid_label')}
        else:
            if set(payload) != {'label'}:
                raise ValueError('invalid_payload')
            clean = {'label': _text(payload['label'], 1, 120, 'invalid_label')}
    else:
        if action == 'setFlags':
            if set(payload) != {'saved', 'later'} or type(payload['saved']) is not bool or type(payload['later']) is not bool:
                raise ValueError('invalid_payload')
            clean = {'saved': payload['saved'], 'later': payload['later']}
        elif action == 'setMode':
            if set(payload) != {'mode'} or payload['mode'] not in ('deep', 'light', None):
                raise ValueError('invalid_payload')
            clean = {'mode': payload['mode']}
        elif action == 'setLink':
            if set(payload) != {'vid', 'oid', 'linked'} or not _is_uuid(payload['vid']) or not _is_uuid(payload['oid']):
                raise ValueError('invalid_payload')
            if type(payload['linked']) is not bool:
                raise ValueError('invalid_payload')
            clean = {'vid': payload['vid'], 'oid': payload['oid'], 'linked': payload['linked']}
        elif action == 'checkpoint':
            if set(payload) != {'vid', 'stage', 'text', 'locator'} or not _is_uuid(payload['vid']):
                raise ValueError('invalid_payload')
            stage = _int(payload['stage'], 1, 6, 'invalid_stage')
            text = payload['text']
            locator = payload['locator']
            if not isinstance(text, str) or len(text.encode('utf-8')) > reading.NOTE_TEXT_MAX * 4 or len(text) > reading.NOTE_TEXT_MAX:
                raise ValueError('invalid_text')
            if any(unicodedata.category(c)[0] == 'C' and c not in '\n\t' for c in text):
                raise ValueError('invalid_text')
            if not isinstance(locator, str) or len(locator) > reading.LOCATOR_MAX:
                raise ValueError('invalid_locator')
            clean = {'vid': payload['vid'], 'stage': stage, 'text': text, 'locator': locator}
        elif action == 'setStage':
            if set(payload) != {'vid', 'stage'} or not _is_uuid(payload['vid']):
                raise ValueError('invalid_payload')
            clean = {'vid': payload['vid'], 'stage': _int(payload['stage'], 0, 6, 'invalid_stage')}
        else:  # setLightDone / setOriginal / setFinished
            if set(payload) != {'vid', 'value'} or not _is_uuid(payload['vid']):
                raise ValueError('invalid_payload')
            if type(payload['value']) is not bool:
                raise ValueError('invalid_payload')
            clean = {'vid': payload['vid'], 'value': payload['value']}
    return {
        'operationId': operation_id,
        'target': data['target'],
        'expectedRevision': expected,
        'action': action,
        'payload': clean,
    }


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def request_digest(command):
    body = {key: command[key] for key in ('operationId', 'target', 'expectedRevision', 'action', 'payload')}
    return hashlib.sha256(_canonical(body).encode('utf-8')).hexdigest()


def _now_iso(now):
    if isinstance(now, datetime):
        if now.tzinfo is None:
            raise ValueError('invalid_clock')
        return now.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    if isinstance(now, str):
        return now
    raise ValueError('invalid_clock')


def _current_revision(db, family, ident):
    if family == 'preferences':
        row = db.execute('SELECT coalesce(max(rev),0) FROM rs_pref').fetchone()
    elif family == 'object':
        row = db.execute('SELECT coalesce(max(rev),0) FROM rs_object WHERE oid=?', (ident,)).fetchone()
    else:
        row = db.execute('SELECT coalesce(max(rev),0) FROM rs_library WHERE wid=?', (ident,)).fetchone()
    return row[0]


def _insert_receipt(db, command, digest, receipt, now_iso):
    db.execute(
        'INSERT INTO rs_receipt(operation_id,digest,target,rev,result_json,created) VALUES(?,?,?,?,?,?)',
        (command['operationId'], digest, receipt['target'], receipt['revision'],
         _canonical(receipt), now_iso))


def _mutate(db, command, rev, now):
    family, ident = _parse_target(command['target'])
    action = command['action']
    payload = command['payload']
    now_iso = _now_iso(now)
    if family == 'preferences':
        db.execute('INSERT INTO rs_pref(rev,config_json,created) VALUES(?,?,?)',
                   (rev, _canonical(payload['config']), now_iso))
        return
    if family == 'object':
        if action == 'createObject':
            if db.execute('SELECT 1 FROM rs_object WHERE oid=?', (ident,)).fetchone():
                raise ValueError('revision_conflict')
            db.execute('INSERT INTO rs_object(oid,kind,label,rev) VALUES(?,?,?,?)',
                       (ident, payload['kind'], payload['label'], rev))
        else:
            row = db.execute('SELECT rev FROM rs_object WHERE oid=?', (ident,)).fetchone()
            if row is None:
                raise ValueError('not_found')
            if db.execute('UPDATE rs_object SET label=?,rev=? WHERE oid=? AND rev=?',
                          (payload['label'], rev, ident, row[0])).rowcount != 1:
                raise ValueError('revision_conflict')
        return
    reading.apply_work(db, command, rev, now)


def apply(db, command, now):
    """Apply one parsed command inside an existing transaction with CAS + receipt."""
    if not db.in_transaction:
        raise RuntimeError('transaction_required')
    digest = request_digest(command)
    previous = db.execute('SELECT digest,result_json FROM rs_receipt WHERE operation_id=?',
                          (command['operationId'],)).fetchone()
    if previous:
        if previous[0] != digest:
            raise ValueError('operation_conflict')
        return json.loads(previous[1])
    family, ident = _parse_target(command['target'])
    if family == 'work' and db.execute('SELECT 1 FROM rs_work WHERE wid=?', (ident,)).fetchone() is None:
        raise ValueError('not_found')
    if family == 'object' and command['action'] == 'renameObject':
        if db.execute('SELECT 1 FROM rs_object WHERE oid=?', (ident,)).fetchone() is None:
            raise ValueError('not_found')
    current = _current_revision(db, family, ident)
    if current != command['expectedRevision']:
        raise ValueError('revision_conflict')
    rev = command['expectedRevision'] + 1
    _mutate(db, command, rev, now)
    now_iso = _now_iso(now)
    receipt = {
        'operationId': command['operationId'], 'target': command['target'],
        'revision': rev, 'action': command['action'], 'appliedAt': now_iso,
    }
    _insert_receipt(db, command, digest, receipt, now_iso)
    return receipt
