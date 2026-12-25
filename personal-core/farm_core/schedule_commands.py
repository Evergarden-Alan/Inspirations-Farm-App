"""Validated schedule rule commands with idempotent receipts (A1c T3)."""
import hashlib
import json
import re
from datetime import date, datetime, timedelta
from .schedule import expand
from .schedule_reader import connect_reader, load_versions, load_exceptions
from .schedule_tx import commit_once, Conflict
from .today import day_of, validate as validate_day

class ValidationError(ValueError):
    pass

IDENT_RE = re.compile(r'[A-Za-z0-9_-]{1,64}')
TIME_RE = re.compile(r'([01][0-9]|2[0-3]):[0-5][0-9]')
CONTROL_RE = re.compile(r'[\x00-\x1f\x7f-\x9f]')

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
    _require(CONTROL_RE.search(value) is None)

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
            st = datetime.fromisoformat('2000-01-01T' + s['start'] + ':00')
            en = datetime.fromisoformat('2000-01-01T' + s['end'] + ':00') + timedelta(days=s['endDayOffset'])
            _require(0 < (en - st).total_seconds() < 86400)
    return dict(value, weekdays=sorted(weekdays), slots=parsed)

def validate_command(command):
    _require(isinstance(command, dict))
    action = command.get('action')
    _require(action in ('create', 'revise', 'disable', 'cancel', 'override', 'restore'))
    required = {'operationId', 'baseRevision', 'confirmed', 'action'}
    allowed = set(required)
    if action in ('create', 'revise'):
        required.add('rule')
        allowed.add('rule')
    if action == 'revise':
        allowed.add('confirmAffected')
    if action == 'disable':
        required.update({'effectiveFrom', 'ruleId'})
        allowed.update({'effectiveFrom', 'ruleId', 'confirmAffected', 'rule'})
    if action in ('cancel', 'override', 'restore'):
        required.update({'ruleId', 'localStartDate', 'slotId'})
        allowed.update({'ruleId', 'localStartDate', 'slotId'})
    if action == 'override':
        required.add('slot')
        allowed.add('slot')
    _require(required.issubset(command) and set(command).issubset(allowed))
    _ident(command['operationId'])
    _require(isinstance(command['baseRevision'], str) and re.fullmatch(r's[0-9]+', command['baseRevision']))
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
    if 'confirmAffected' in result:
        _require(type(result['confirmAffected']) is bool)
    if 'effectiveFrom' in result and 'rule' in result:
        result['rule'] = dict(result['rule'], effectiveFrom=result['effectiveFrom'],
                              ruleId=result.get('ruleId', result['rule']['ruleId']))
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
    rows = db.execute(
        'SELECT rule_id, version, effective_from, body FROM schedule_rule'
        + (' WHERE rule_id=?' if rule_id else '') + ' ORDER BY rule_id, version',
        (rule_id,) if rule_id else (),
    ).fetchall()
    versions = []
    for rid, version, eff, body in rows:
        rule = json.loads(body)
        if rule.get('ruleId') != rid or rule.get('effectiveFrom') != eff:
            raise ValueError('corrupt_rule')
        rule['ruleVersion'] = version
        rule['effectiveFrom'] = eff
        versions.append(rule)
    return versions

def _exceptions(db):
    out = {}
    for rid, day, slot_id, action, payload, origin_version in db.execute(
            'SELECT rule_id, local_day, slot_id, action, payload, origin_version FROM schedule_exception'):
        row = {'action': action, 'originVersion': origin_version}
        if action == 'override':
            row['slot'] = json.loads(payload)
        out[(rid, day, slot_id)] = row
    return out

def _validate_projection(versions, exceptions, target_days):
    for target in target_days:
        rows = expand(target, versions, exceptions)
        validate_day(target, dict(date=target, revision='preview', coverage='complete', slots=rows))

def _rule_for(command, versions):
    """Resolve the rule version a create/revise/disable command produces."""
    rule = command.get('rule')
    action = command['action']
    if rule is None:
        rid = command['ruleId']
        candidates = [v for v in versions if v['ruleId'] == rid]
        if not candidates:
            raise Conflict('RULE_NOT_FOUND')
        latest = max(candidates, key=lambda v: (v['effectiveFrom'], v['ruleVersion']))
        rule = dict(latest)
        rule.pop('ruleVersion', None)
        rule['effectiveFrom'] = command['effectiveFrom']
        rule['enabled'] = False
    return dict(rule)

def _affected_exceptions(exceptions, rule_id, effective_from, rule):
    affected = []
    active_slots = {s['slotId'] for s in rule['slots']} if rule['enabled'] else set()
    active_weekdays = set(rule['weekdays']) if rule['enabled'] else set()
    for (rid, day, slot_id), row in exceptions.items():
        if rid != rule_id or day < effective_from:
            continue
        weekday = date.fromisoformat(day).isoweekday()
        within_range = rule['effectiveUntil'] is None or day <= rule['effectiveUntil']
        still_effective = (
            row['action'] == 'override'
            and slot_id in active_slots
            and within_range
            and weekday in active_weekdays
        )
        if not still_effective:
            affected.append({'ruleId': rid, 'localStartDate': day, 'slotId': slot_id, 'action': row['action']})
    return affected

def _slot_start(rule, day, slot):
    return datetime.fromisoformat(day + 'T' + slot['start'] + ':00+08:00')

def _resolve_instance(db, rule_id, local_day, slot_id, versions, exceptions):
    """Verify the referenced instance exists in the current projection."""
    applicable = [v for v in versions if v['ruleId'] == rule_id and v['effectiveFrom'] <= local_day]
    if not applicable:
        raise Conflict('TARGET_MISSING')
    rule = max(applicable, key=lambda v: (v['effectiveFrom'], v['ruleVersion']))
    if not rule['enabled']:
        raise Conflict('TARGET_MISSING')
    if date.fromisoformat(local_day).isoweekday() not in rule['weekdays']:
        raise Conflict('TARGET_MISSING')
    if rule['effectiveUntil'] is not None and local_day > rule['effectiveUntil']:
        raise Conflict('TARGET_MISSING')
    slot = next((s for s in rule['slots'] if s['slotId'] == slot_id), None)
    if slot is None:
        raise Conflict('TARGET_MISSING')
    current = exceptions.get((rule_id, local_day, slot_id))
    return rule, slot, current

def _check_not_started(now, rule, local_day, slot):
    start = _slot_start(rule, local_day, slot)
    if start <= now:
        raise Conflict('SLOT_STARTED')

def _future_version_exists(db, rule_id, effective_from):
    row = db.execute(
        'SELECT 1 FROM schedule_rule WHERE rule_id=? AND effective_from>? LIMIT 1',
        (rule_id, effective_from)).fetchone()
    return row is not None

def _mutate_for(command, now):
    action = command['action']
    def mutate(db):
        if action in ('create', 'revise', 'disable'):
            versions = _active_versions(db)
            exceptions = _exceptions(db)
            rule = _rule_for(command, versions)
            rid = rule['ruleId']
            exists = db.execute('SELECT 1 FROM schedule_rule WHERE rule_id=?', (rid,)).fetchone()
            if action == 'create' and exists:
                raise Conflict('RULE_EXISTS')
            if action in ('revise', 'disable') and not exists:
                raise Conflict('RULE_NOT_FOUND')
            if action in ('revise', 'disable'):
                if _future_version_exists(db, rid, rule['effectiveFrom']):
                    raise Conflict('FUTURE_VERSION_EXISTS')
                if action == 'disable' and rule['effectiveFrom'] < command.get('effectiveFrom', rule['effectiveFrom']):
                    raise Conflict('STALE_REVISION')
                affected = _affected_exceptions(exceptions, rid, rule['effectiveFrom'], rule)
                if affected and command.get('confirmAffected') is not True:
                    raise Conflict('AFFECTED_EXCEPTIONS_REQUIRE_CONFIRM')
            version = db.execute(
                'SELECT COALESCE(MAX(version),0)+1 FROM schedule_rule WHERE rule_id=?', (rid,)).fetchone()[0]
            body = json.dumps(rule, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            db.execute('INSERT INTO schedule_rule VALUES (?,?,?,?)', (rid, version, rule['effectiveFrom'], body))
            return rid
        versions = _active_versions(db)
        exceptions = _exceptions(db)
        rule_id, local_day, slot_id = command['ruleId'], command['localStartDate'], command['slotId']
        current = exceptions.get((rule_id, local_day, slot_id))
        if action == 'cancel':
            if current and current['action'] == 'cancel':
                raise Conflict('TARGET_MISSING')
            rule, slot, _ = _resolve_instance(db, rule_id, local_day, slot_id, versions, exceptions)
            _check_not_started(now, rule, local_day, slot)
            origin = current.get('originVersion') if current else None
            if origin is None:
                origin = max(v['ruleVersion'] for v in versions
                             if v['ruleId'] == rule_id and v['effectiveFrom'] <= local_day)
            db.execute('INSERT OR REPLACE INTO schedule_exception VALUES (?,?,?,?,?,?)',
                       (rule_id, local_day, slot_id, 'cancel', None, origin))
            return rule_id
        if action == 'override':
            rule, slot, _ = _resolve_instance(db, rule_id, local_day, slot_id, versions, exceptions)
            _check_not_started(now, rule, local_day, slot)
            payload = json.dumps(command['slot'], ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            if current is None:
                origin = max(v['ruleVersion'] for v in versions
                             if v['ruleId'] == rule_id and v['effectiveFrom'] <= local_day)
                db.execute('INSERT INTO schedule_exception VALUES (?,?,?,?,?,?)',
                           (rule_id, local_day, slot_id, 'override', payload, origin))
            else:
                db.execute(
                    'UPDATE schedule_exception SET action=?, payload=? WHERE rule_id=? AND local_day=? AND slot_id=?',
                    ('override', payload, rule_id, local_day, slot_id))
            return rule_id
        if action == 'restore':
            if current is None or current['action'] not in ('cancel', 'override'):
                raise Conflict('TARGET_MISSING')
            db.execute('DELETE FROM schedule_exception WHERE rule_id=? AND local_day=? AND slot_id=?',
                       (rule_id, local_day, slot_id))
            return rule_id
        raise Conflict('UNKNOWN_ACTION')
    return mutate

def _wrap_mutate(mutate):
    def wrapped(db):
        rid = mutate(db)
        _after_mutate(db)
        return rid
    return wrapped

def _projection_dates(command, rule):
    if command['action'] in ('create', 'revise', 'disable'):
        base = date.fromisoformat(rule['effectiveFrom'])
    else:
        base = date.fromisoformat(command['localStartDate'])
    out = []
    for offset in range(-1, 2):
        d = base + timedelta(days=offset)
        out.append(d.isoformat())
    # Cross-midnight instances starting on the target also project into the next logical day.
    out.append((base + timedelta(days=2)).isoformat())
    return sorted(set(out))

def _verify_projection_for(command):
    def verify(db):
        versions = _active_versions(db)
        exceptions = _exceptions(db)
        if command['action'] in ('create', 'revise', 'disable'):
            rule = command.get('rule') or _rule_for(command, versions)
            target = rule['effectiveFrom']
        else:
            rule = None
            target = command['localStartDate']
        base = date.fromisoformat(target)
        days = sorted({(base + timedelta(days=offset)).isoformat() for offset in (-1, 0, 1, 2)})
        for day in days:
            rows = expand(day, versions, exceptions)
            validate_day(day, dict(date=day, revision='preview', coverage='complete', slots=rows))
    return verify

def preview(root, command, now):
    validated = validate_command(command)
    with connect_reader(root) as db:
        rev = db.execute('SELECT rev FROM schedule_state WHERE singleton=1').fetchone()[0]
        versions = _active_versions(db)
        exceptions = _exceptions(db)
        rule = validated.get('rule')
        action = validated['action']
        if action in ('create', 'revise', 'disable') and rule is None:
            base_rule = _rule_for(validated, versions)
            rule = dict(base_rule, ruleVersion=999, enabled=False)
        if rule is not None:
            if action == 'create':
                versions = versions + [dict(rule, ruleVersion=999)]
            elif action == 'revise':
                versions = [v for v in versions
                            if not (v['ruleId'] == rule['ruleId'] and v['effectiveFrom'] == rule['effectiveFrom'])]
                versions = versions + [dict(rule, ruleVersion=999)]
            elif action == 'disable':
                versions = [v for v in versions
                            if not (v['ruleId'] == rule['ruleId'] and v['effectiveFrom'] == rule['effectiveFrom'])]
                versions = versions + [dict(rule, ruleVersion=999, enabled=False)]
        else:
            key = (validated['ruleId'], validated['localStartDate'], validated['slotId'])
            if action == 'cancel':
                exceptions[key] = {'action': 'cancel'}
            elif action == 'override':
                exceptions[key] = {'action': 'override', 'slot': validated['slot']}
            elif action == 'restore':
                exceptions.pop(key, None)
        if action in ('create', 'revise', 'disable'):
            base = rule['effectiveFrom']
            affected = _affected_exceptions(exceptions, rule['ruleId'], rule['effectiveFrom'], rule) \
                if action in ('revise', 'disable') and action != 'create' else []
        else:
            base = validated['localStartDate']
            affected = []
        start_day = date.fromisoformat(base)
        days = []
        for offset in range(7):
            calendar_day = (start_day + timedelta(days=offset)).isoformat()
            collected = {}
            for logical_offset in (-1, 0):
                logical_day = (start_day + timedelta(days=offset + logical_offset)).isoformat()
                for row in expand(logical_day, versions, exceptions):
                    if row['localStartDate'] != calendar_day:
                        continue
                    key = (row['ruleId'], row['localStartDate'], row['slotId'])
                    collected[key] = row
            day_rows = sorted(collected.values(),
                              key=lambda r: (r['startsAt'], r['ruleId'], r['slotId']))
            days.append(day_rows)
        slots = days[0] if days else []
    return {
        'operationId': validated['operationId'],
        'baseRevision': f's{rev}',
        'preview': {
            'days': days,
            'slots': slots,
            'affectedExceptions': len(affected),
            'affected': affected,
        },
    }

def apply(root, command, now):
    validated = validate_command(command)
    digest = canonical_digest(validated)
    stamp = _now_iso(now)
    mutate = _wrap_mutate(_mutate_for(validated, now))
    verify = _verify_projection_for(validated)
    return commit_once(root, validated, digest, stamp, mutate, verify=verify)
