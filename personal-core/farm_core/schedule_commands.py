"""Validated schedule rule commands with idempotent receipts (A1c T3)."""
import hashlib
import json
from datetime import date
from .schedule import expand
from .schedule_reader import connect_reader, load_versions, load_exceptions, read_day
from .schedule_tx import commit_once, Conflict
from .today import day_of

class ValidationError(ValueError):
    pass

IDENT_RE = __import__('re').compile(r'[A-Za-z0-9_-]{1,64}')
TIME_RE = __import__('re').compile(r'([01][0-9]|2[0-3]):[0-5][0-9]')

def _require(ok, code='INVALID_COMMAND'):
    if not ok:
        raise ValidationError(code)

def _ident(value):
    _require(isinstance(value, str) and IDENT_RE.fullmatch(value))

def _day(value):
    _require(isinstance(value, str))
    day_of(value)
    return value

def _title(value):
    _require(isinstance(value, str) and 1 <= len(value) <= 120 and value == value.strip())

def _time(value):
    _require(isinstance(value, str) and TIME_RE.fullmatch(value))

def _slot(value):
    _require(isinstance(value, dict) and set(value) == {'slotId', 'title', 'start', 'end', 'endDayOffset'})
    _ident(value['slotId']); _title(value['title']); _time(value['start'])
    offset = value['endDayOffset']
    _require(type(offset) is int and offset in (0, 1))
    if value['end'] is None:
        _require(offset == 0)
    else:
        _time(value['end'])
    return dict(value)

def _rule(value):
    _require(isinstance(value, dict) and set(value) == {
        'ruleId', 'name', 'timezone', 'effectiveFrom', 'effectiveUntil', 'weekdays', 'enabled', 'slots'})
    _ident(value['ruleId']); _title(value['name'])
    _require(value['timezone'] == 'Asia/Shanghai')
    start = _day(value['effectiveFrom'])
    end = value['effectiveUntil']
    if end is not None:
        _day(end)
        _require(start <= end)
    weekdays = value['weekdays']
    _require(isinstance(weekdays, list) and 1 <= len(weekdays) <= 7)
    _require(all(type(w) is int and 1 <= w <= 7 for w in weekdays))
    _require(len(set(weekdays)) == len(weekdays))
    _require(type(value['enabled']) is bool)
    slots = value['slots']
    _require(isinstance(slots, list) and 1 <= len(slots) <= 12)
    parsed = [_slot(s) for s in slots]
    ids = [s['slotId'] for s in parsed]
    _require(len(set(ids)) == len(ids))
    for s in parsed:
        if s['end'] is not None:
            from datetime import datetime, timedelta
            st = datetime.fromisoformat('2000-01-01T'+s['start']+':00')
            en = datetime.fromisoformat('2000-01-01T'+s['end']+':00') + timedelta(days=s['endDayOffset'])
            _require(0 < (en - st).total_seconds() < 86400)
    return dict(value, weekdays=sorted(weekdays), slots=parsed)

def validate_command(command):
    _require(isinstance(command, dict))
    action = command.get('action')
    _require(action in ('create', 'revise', 'disable', 'cancel', 'override', 'restore'))
    allowed = {'operationId', 'baseRevision', 'confirmed', 'action'}
    if action in ('create', 'revise'):
        allowed.add('rule')
    if action == 'disable':
        allowed.update({'effectiveFrom', 'ruleId'})
        if 'rule' in command:
            allowed.add('rule')
    if action in ('cancel', 'override', 'restore'):
        allowed.update({'ruleId', 'localStartDate', 'slotId'})
    if action == 'override':
        allowed.add('slot')
    _require(set(command) == allowed)
    _ident(command['operationId'])
    _require(isinstance(command['baseRevision'], str) and __import__('re').fullmatch(r's[0-9]+', command['baseRevision']))
    _require(command['confirmed'] is True)
    result = dict(command)
    if 'rule' in result:
        result['rule'] = _rule(result['rule'])
    if 'slot' in result:
        result['slot'] = _slot(result['slot'])
        _require(result['slot']['slotId'] == result.get('slotId'))
    if 'ruleId' in result:
        _ident(result['ruleId'])
    if 'localStartDate' in result:
        _day(result['localStartDate'])
    if 'slotId' in result and action in ('cancel', 'override', 'restore'):
        _ident(result['slotId'])
    if 'effectiveFrom' in result:
        _day(result['effectiveFrom'])
    if 'effectiveFrom' in result and 'rule' in result:
        result['rule'] = dict(result['rule'], effectiveFrom=result['effectiveFrom'], ruleId=result.get('ruleId', result['rule']['ruleId']))
    if action == 'disable' and 'rule' not in result:
        result['ruleId'] = result.get('ruleId') or result.get('rule', {}).get('ruleId')
        _require(result.get('ruleId') is not None)
    return result

def canonical_digest(command):
    payload = json.dumps(command, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(payload.encode()).hexdigest()

def _after_mutate(db):  # test seam
    return None

def _now_iso(now):
    if now.tzinfo is None:
        raise ValidationError('naive_now')
    return now.astimezone(__import__('datetime').timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

def _active_versions(db, rule_id=None):
    versions = []
    for verdict, version, body in db.execute('SELECT effective_from, version, body FROM schedule_rule' + (' WHERE rule_id=?' if rule_id else '') + ' ORDER BY rule_id, version', (rule_id,) if rule_id else ()):
        pass
    rows = db.execute('SELECT rule_id, version, effective_from, body FROM schedule_rule ORDER BY rule_id, version').fetchall()
    for rid, version, eff, body in rows:
        rule = json.loads(body)
        rule['ruleVersion'] = version
        rule['effectiveFrom'] = eff
        versions.append(rule)
    return versions

def _exceptions(db):
    out = {}
    for rid, day, slot_id, action, payload in db.execute('SELECT rule_id, local_day, slot_id, action, payload FROM schedule_exception'):
        row = {'action': action}
        if action == 'override':
            row['slot'] = json.loads(payload)
        out[(rid, day, slot_id)] = row
    return out

def _mutate_for(command):
    action = command['action']
    def mutate(db):
        if action in ('create', 'revise', 'disable'):
            rule = command.get('rule')
            if rule is None:
                found = db.execute('SELECT body FROM schedule_rule WHERE rule_id=? ORDER BY version DESC LIMIT 1', (command['ruleId'],)).fetchone()
                if not found:
                    raise Conflict('RULE_NOT_FOUND')
                base_rule = json.loads(found[0])
                rule = dict(base_rule, effectiveFrom=command['effectiveFrom'], enabled=False)
            rid_for_check = rule['ruleId']
            exists = db.execute('SELECT 1 FROM schedule_rule WHERE rule_id=?', (rid_for_check,)).fetchone()
            if action == 'create' and exists:
                raise Conflict('RULE_EXISTS')
            if action in ('revise', 'disable') and not exists:
                raise Conflict('RULE_NOT_FOUND')
            version = db.execute('SELECT COALESCE(MAX(version),0)+1 FROM schedule_rule WHERE rule_id=?', (rule['ruleId'],)).fetchone()[0]
            body = json.dumps(rule, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            db.execute('INSERT INTO schedule_rule VALUES (?,?,?,?)', (rule['ruleId'], version, rule['effectiveFrom'], body))
            return rule['ruleId']
        rule_id, local_day, slot_id = command['ruleId'], command['localStartDate'], command['slotId']
        current = db.execute('SELECT action, payload, origin_version FROM schedule_exception WHERE rule_id=? AND local_day=? AND slot_id=?', (rule_id, local_day, slot_id)).fetchone()
        if action == 'cancel':
            if current and current[0] == 'cancel':
                raise Conflict('TARGET_MISSING')
            origin = current[2] if current else db.execute('SELECT MAX(version) FROM schedule_rule WHERE rule_id=? AND effective_from<=?', (rule_id, local_day)).fetchone()[0]
            if origin is None:
                raise Conflict('TARGET_MISSING')
            db.execute('INSERT OR REPLACE INTO schedule_exception VALUES (?,?,?,?,?,?)', (rule_id, local_day, slot_id, 'cancel', None, origin))
            return rule_id
        if action == 'override':
            if current is None:
                origin = db.execute('SELECT MAX(version) FROM schedule_rule WHERE rule_id=? AND effective_from<=?', (rule_id, local_day)).fetchone()[0]
                if origin is None:
                    raise Conflict('TARGET_MISSING')
                payload = json.dumps(command['slot'], ensure_ascii=False, sort_keys=True, separators=(',', ':'))
                db.execute('INSERT INTO schedule_exception VALUES (?,?,?,?,?,?)', (rule_id, local_day, slot_id, 'override', payload, origin))
                return rule_id
            payload = json.dumps(command['slot'], ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            db.execute('UPDATE schedule_exception SET action=?, payload=? WHERE rule_id=? AND local_day=? AND slot_id=?', ('override', payload, rule_id, local_day, slot_id))
            return rule_id
        if action == 'restore':
            if current is None:
                raise Conflict('TARGET_MISSING')
            db.execute('DELETE FROM schedule_exception WHERE rule_id=? AND local_day=? AND slot_id=?', (rule_id, local_day, slot_id))
            return rule_id
        raise Conflict('UNKNOWN_ACTION')
    return mutate

def _wrap_mutate(mutate):
    def wrapped(db):
        rid = mutate(db)
        _after_mutate(db)
        return rid
    return wrapped

def preview(root, command, now):
    from datetime import date as _date, timedelta
    validated = validate_command(command)
    with connect_reader(root) as db:
        rev = db.execute('SELECT rev FROM schedule_state WHERE singleton=1').fetchone()[0]
        versions = _active_versions(db)
        exceptions = _exceptions(db)
        rule = validated.get('rule')
        if rule is not None:
            if validated['action'] == 'create':
                versions.append(dict(rule, ruleVersion=999))
            elif validated['action'] == 'revise':
                versions = [v for v in versions if not (v['ruleId'] == rule['ruleId'] and v['effectiveFrom'] == rule['effectiveFrom'])]
                versions.append(dict(rule, ruleVersion=999))
            elif validated['action'] == 'disable':
                versions = [v for v in versions if not (v['ruleId'] == rule['ruleId'] and v['effectiveFrom'] == validated['effectiveFrom'])]
                versions.append(dict(rule, ruleVersion=999, enabled=False))
        else:
            key = (validated['ruleId'], validated['localStartDate'], validated['slotId'])
            if validated['action'] == 'cancel':
                exceptions[key] = {'action': 'cancel'}
            elif validated['action'] == 'override':
                exceptions[key] = {'action': 'override', 'slot': validated['slot']}
            elif validated['action'] == 'restore':
                exceptions.pop(key, None)
    base = validated['rule']['effectiveFrom'] if rule is not None else validated['localStartDate']
    start_day = _date.fromisoformat(base)
    days = [expand((start_day + timedelta(days=offset)).isoformat(), versions, exceptions) for offset in range(7)]
    return {'operationId': validated['operationId'], 'baseRevision': f's{rev}', 'preview': {'days': days, 'slots': days[0]}}

def apply(root, command, now):
    validated = validate_command(command)
    digest = canonical_digest(validated)
    stamp = _now_iso(now)
    mutate = _wrap_mutate(_mutate_for(validated))
    result = commit_once(root, validated, digest, stamp, mutate)
    if result['state'] == 'committed':
        target = validated.get('localStartDate') or validated.get('effectiveFrom') or (
            validated['rule']['effectiveFrom'] if 'rule' in validated else None)
        if target:
            read_day(root, target)
    return result
