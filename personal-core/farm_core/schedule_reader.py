from contextlib import contextmanager
from .store import connect
from .schedule import expand

@contextmanager
def connect_reader(root):
    db = connect(root)
    try:
        yield db
    finally:
        db.close()

def load_versions(db):
    versions = []
    for rid, version, eff, body in db.execute('SELECT rule_id, version, effective_from, body FROM schedule_rule ORDER BY rule_id, version'):
        import json
        rule = json.loads(body)
        rule['ruleVersion'] = version
        rule['effectiveFrom'] = eff
        versions.append(rule)
    return versions

def load_exceptions(db):
    import json
    out = {}
    for rid, day, slot_id, action, payload in db.execute('SELECT rule_id, local_day, slot_id, action, payload FROM schedule_exception'):
        row = {'action': action}
        if action == 'override':
            row['slot'] = json.loads(payload)
        out[(rid, day, slot_id)] = row
    return out

def read_day(root, target):
    with connect_reader(root) as db:
        db.execute('BEGIN')
        try:
            rev = db.execute('SELECT rev FROM schedule_state WHERE singleton=1').fetchone()[0]
            versions = load_versions(db)
            exceptions = load_exceptions(db)
        finally:
            db.execute('ROLLBACK')
    slots = expand(target, versions, exceptions)
    return {'date': target, 'revision': f's{rev}', 'coverage': 'complete', 'slots': slots}

def read_management(root, target):
    with connect_reader(root) as db:
        rev = db.execute('SELECT rev FROM schedule_state WHERE singleton=1').fetchone()[0]
        versions = load_versions(db)
        exceptions = load_exceptions(db)
    rows = [dict(ruleId=k[0], localStartDate=k[1], slotId=k[2], action=v['action'], title=v['slot']['title'] if v['action'] == 'override' else None) for k, v in exceptions.items() if k[1] == target]
    return {'date': target, 'revision': f's{rev}', 'rules': versions, 'exceptions': rows}
