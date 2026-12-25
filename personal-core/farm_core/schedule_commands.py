"""Validated schedule rule commands with idempotent receipts (A1c T3)."""
import hashlib
import json
import re
from datetime import date, datetime, timedelta
from .schedule import expand
from .schedule_reader import connect_reader, load_versions, load_exceptions
from .schedule_tx import commit_once, Conflict
from .today import TZ, day_of, validate as validate_day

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

def _active_rule_for(versions, rule_id, day):
    applicable = [v for v in versions if v['ruleId'] == rule_id and v['effectiveFrom'] <= day]
    if not applicable:
        return None
    return max(applicable, key=lambda v: (v['effectiveFrom'], v.get('ruleVersion', 0)))


def _rule_applies(rule, day, slot_id):
    if rule is None or not rule.get('enabled'):
        return False
    if rule['effectiveFrom'] > day:
        return False
    if rule.get('effectiveUntil') is not None and day > rule['effectiveUntil']:
        return False
    if date.fromisoformat(day).isoweekday() not in rule['weekdays']:
        return False
    return any(slot['slotId'] == slot_id for slot in rule['slots'])


def _affected_exceptions(old_versions, new_versions, exceptions, rule_id, effective_from):
    affected = []
    for (rid, day, slot_id), row in sorted(exceptions.items()):
        if rid != rule_id or day < effective_from:
            continue
        before_rule = _active_rule_for(old_versions, rid, day)
        after_rule = _active_rule_for(new_versions, rid, day)
        before = _rule_applies(before_rule, day, slot_id)
        after = _rule_applies(after_rule, day, slot_id)
        if before == after:
            continue
        affected.append({
            'ruleId': rid,
            'localStartDate': day,
            'slotId': slot_id,
            'action': row['action'],
            'state': 'suspended' if before else 'reactivated',
        })
    return affected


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


def _versions_with_change(action, versions, rule):
    if action == 'create':
        return list(versions) + [dict(rule, ruleVersion=999)]
    if action in ('revise', 'disable'):
        kept = [v for v in versions
                if not (v['ruleId'] == rule['ruleId'] and v['effectiveFrom'] == rule['effectiveFrom'])]
        added = dict(rule, ruleVersion=999)
        if action == 'disable':
            added['enabled'] = False
        return kept + [added]
    return list(versions)


def _exceptions_with_change(action, exceptions, command):
    result = dict(exceptions)
    if action in ('cancel', 'override', 'restore'):
        key = (command['ruleId'], command['localStartDate'], command['slotId'])
        if action == 'cancel':
            result[key] = {'action': 'cancel'}
        elif action == 'override':
            result[key] = {'action': 'override', 'slot': command['slot']}
        else:
            result.pop(key, None)
    return result


def _slot_start(rule, day, slot):
    return datetime.fromisoformat(day + 'T' + slot['start'] + ':00+08:00')


def _resolve_instance(rule_id, local_day, slot_id, versions):
    """Verify the referenced instance exists in the current projection."""
    rule = _active_rule_for(versions, rule_id, local_day)
    if rule is None:
        raise Conflict('TARGET_MISSING')
    if not rule['enabled']:
        raise Conflict('TARGET_MISSING')
    if date.fromisoformat(local_day).isoweekday() not in rule['weekdays']:
        raise Conflict('TARGET_MISSING')
    if rule['effectiveUntil'] is not None and local_day > rule['effectiveUntil']:
        raise Conflict('TARGET_MISSING')
    slot = next((s for s in rule['slots'] if s['slotId'] == slot_id), None)
    if slot is None:
        raise Conflict('TARGET_MISSING')
    return rule, slot


def _check_not_started(now, start):
    if start <= now:
        raise Conflict('SLOT_STARTED')


def _future_version_exists(versions, rule_id, effective_from):
    return any(v['ruleId'] == rule_id and v['effectiveFrom'] > effective_from for v in versions)


def _local_now(now):
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise ValidationError('naive_now')
    return now.astimezone(TZ)


def _rule_history_started(rule_id, effective_from, now_local, old_versions, new_versions, exceptions):
    today = now_local.date()
    today_s = today.isoformat()
    if effective_from > today_s:
        return False
    ef = date.fromisoformat(effective_from)
    earliest = max(ef, today - timedelta(days=7))
    days = set()
    cursor = earliest
    while cursor <= today + timedelta(days=1):
        days.add(cursor.isoformat())
        cursor += timedelta(days=1)
    for offset in (0, 1, 7):
        d = ef + timedelta(days=offset)
        if d <= today + timedelta(days=1):
            days.add(d.isoformat())
    for day in sorted(days):
        for versions in (old_versions, new_versions):
            try:
                rows = expand(day, versions, exceptions)
            except ValueError:
                continue
            for row in rows:
                if row['ruleId'] != rule_id or row['localStartDate'] < effective_from:
                    continue
                if datetime.fromisoformat(row['startsAt']) <= now_local:
                    return True
    return False


def _judge_command(command, old_versions, exceptions, now_local, require_confirm=True):
    """Pure before/after judgement used by preview and the write transaction."""
    action = command['action']
    old = list(old_versions)
    new = old
    affected = []
    if action in ('create', 'revise', 'disable'):
        rule = _rule_for(command, old)
        new = _versions_with_change(action, old, rule)
        if action in ('revise', 'disable'):
            if _rule_history_started(rule['ruleId'], rule['effectiveFrom'], now_local, old, new, exceptions):
                raise Conflict('SLOT_STARTED')
            affected = _affected_exceptions(old, new, exceptions, rule['ruleId'], rule['effectiveFrom'])
            if require_confirm and affected and command.get('confirmAffected') is not True:
                raise Conflict('AFFECTED_EXCEPTIONS_REQUIRE_CONFIRM')
        return rule, affected
    rule_id, local_day, slot_id = command['ruleId'], command['localStartDate'], command['slotId']
    current = exceptions.get((rule_id, local_day, slot_id))
    base_rule, base_slot = _resolve_instance(rule_id, local_day, slot_id, old)
    if action == 'cancel':
        if current and current['action'] == 'cancel':
            raise Conflict('TARGET_MISSING')
        effective_slot = current['slot'] if current and current['action'] == 'override' else base_slot
        _check_not_started(now_local, _slot_start(base_rule, local_day, effective_slot))
    elif action == 'override':
        effective_slot = current['slot'] if current and current['action'] == 'override' else base_slot
        _check_not_started(now_local, _slot_start(base_rule, local_day, effective_slot))
        _check_not_started(now_local, _slot_start(base_rule, local_day, command['slot']))
    elif action == 'restore':
        if current is None or current['action'] not in ('cancel', 'override'):
            raise Conflict('TARGET_MISSING')
        if current['action'] == 'override':
            _check_not_started(now_local, _slot_start(base_rule, local_day, current['slot']))
        _check_not_started(now_local, _slot_start(base_rule, local_day, base_slot))
    return None, []


def _next_day(day):
    return (date.fromisoformat(day) + timedelta(days=1)).isoformat()


def _capacity_candidates(versions, exceptions):
    boundaries = set()
    for v in versions:
        boundaries.add(v['effectiveFrom'])
        if v.get('effectiveUntil') is not None:
            boundaries.add(_next_day(v['effectiveUntil']))
    for (_rid, day, _slot) in exceptions:
        boundaries.add(day)
        boundaries.add(_next_day(day))
    days = set()
    for boundary in boundaries:
        base = date.fromisoformat(boundary)
        for offset in range(-1, 8):
            days.add((base + timedelta(days=offset)).isoformat())
    return sorted(days)


def _validate_capacity(versions, exceptions):
    for day in _capacity_candidates(versions, exceptions):
        try:
            expand(day, versions, exceptions)
        except ValueError as err:
            raise Conflict('CAPACITY_EXCEEDED') from err


def _mutate_for(command, now):
    action = command['action']
    now_local = _local_now(now)
    def mutate(db):
        versions = _active_versions(db)
        exceptions = _exceptions(db)
        if action in ('create', 'revise', 'disable'):
            rule, _affected = _judge_command(command, versions, exceptions, now_local)
            rid = rule['ruleId']
            exists = db.execute('SELECT 1 FROM schedule_rule WHERE rule_id=?', (rid,)).fetchone()
            if action == 'create' and exists:
                raise Conflict('RULE_EXISTS')
            if action in ('revise', 'disable') and not exists:
                raise Conflict('RULE_NOT_FOUND')
            if action in ('revise', 'disable'):
                if _future_version_exists(versions, rid, rule['effectiveFrom']):
                    raise Conflict('FUTURE_VERSION_EXISTS')
                if action == 'disable' and rule['effectiveFrom'] < command.get('effectiveFrom', rule['effectiveFrom']):
                    raise Conflict('STALE_REVISION')
            version = db.execute(
                'SELECT COALESCE(MAX(version),0)+1 FROM schedule_rule WHERE rule_id=?', (rid,)).fetchone()[0]
            body = json.dumps(rule, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            db.execute('INSERT INTO schedule_rule VALUES (?,?,?,?)', (rid, version, rule['effectiveFrom'], body))
            return rid
        _judge_command(command, versions, exceptions, now_local)
        rule_id, local_day, slot_id = command['ruleId'], command['localStartDate'], command['slotId']
        current = exceptions.get((rule_id, local_day, slot_id))
        if action == 'cancel':
            origin = current.get('originVersion') if current else None
            if origin is None:
                origin = max(v['ruleVersion'] for v in versions
                             if v['ruleId'] == rule_id and v['effectiveFrom'] <= local_day)
            db.execute('INSERT OR REPLACE INTO schedule_exception VALUES (?,?,?,?,?,?)',
                       (rule_id, local_day, slot_id, 'cancel', None, origin))
            return rule_id
        if action == 'override':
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


def _verify_projection_for(command):
    def verify(db):
        versions = _active_versions(db)
        exceptions = _exceptions(db)
        _validate_capacity(versions, exceptions)
    return verify


def preview(root, command, now):
    validated = validate_command(command)
    now_local = _local_now(now)
    with connect_reader(root) as db:
        rev = db.execute('SELECT rev FROM schedule_state WHERE singleton=1').fetchone()[0]
        versions = _active_versions(db)
        exceptions = _exceptions(db)
        action = validated['action']
        rule, affected = _judge_command(validated, versions, exceptions, now_local, require_confirm=False)
        new_versions = _versions_with_change(action, versions, rule) if rule is not None else versions
        new_exceptions = _exceptions_with_change(action, exceptions, validated)
        _validate_capacity(new_versions, new_exceptions)
        base = rule['effectiveFrom'] if rule is not None else validated['localStartDate']
        start_day = date.fromisoformat(base)
        days = []
        for offset in range(7):
            calendar_day = (start_day + timedelta(days=offset)).isoformat()
            collected = {}
            for logical_offset in (-1, 0):
                logical_day = (start_day + timedelta(days=offset + logical_offset)).isoformat()
                for row in expand(logical_day, new_versions, new_exceptions):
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
