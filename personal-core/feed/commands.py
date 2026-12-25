from datetime import datetime, timezone
import json
import re
import unicodedata
from uuid import uuid4
from .batch import encode, sha
from .paging import INTENTS


def canonical(item, data):
    fields = {'operationId', 'baseRevision', 'sourceRevision', 'action', 'value'}
    if (type(item) is not int or not 0 < item < 2**63 or type(data) is not dict or set(data) != fields
            or type(data['operationId']) is not str
            or not re.fullmatch(r'[A-Za-z0-9_-]{16,80}', data['operationId'])
            or any(type(data[k]) is not int or not 0 <= data[k] < 2**53
                   for k in ('baseRevision', 'sourceRevision')) or data['sourceRevision'] == 0):
        raise ValueError('invalid')
    action, value = data['action'], data['value']
    if action == 'save' and type(value) is bool:
        pass
    elif action == 'read' and value in ('unread', 'read', 'later'):
        pass
    elif action == 'intent' and type(value) is str and value in INTENTS:
        pass
    elif action == 'position' and type(value) is str:
        value = unicodedata.normalize('NFC', value.strip())
        if not 1 <= len(value) <= 64 or any(unicodedata.category(c)[0] == 'C' or c in '  ' for c in value):
            raise ValueError('invalid')
    else:
        raise ValueError('invalid')
    command = dict(data, value=value, itemId=str(item))
    return command, sha(encode(['feed-command-v1', command]).encode())


def apply_command(db, command, digest):
    if not db.in_transaction:
        raise RuntimeError('transaction_required')
    op = command['operationId']
    previous = db.execute('SELECT request_digest,result FROM feed_receipt WHERE operation_id=?', (op,)).fetchone()
    if previous:
        if previous[0] != digest:
            raise ValueError('operation_conflict')
        return json.loads(previous[1])
    item = int(command['itemId'])
    row = db.execute('''SELECT i.revision,coalesce(u.revision,0),coalesce(u.saved,0),
          coalesce(u.read_state,'unread') FROM feed_item i LEFT JOIN feed_user u USING(item_id)
          WHERE i.kind='job' AND i.item_id=?''', (item,)).fetchone()
    if not row:
        raise ValueError('not_found')
    source, base, saved, state = row
    if (source, base) != (command['sourceRevision'], command['baseRevision']):
        raise ValueError('revision_conflict')
    position = None
    action, value = command['action'], command['value']
    if action == 'save':
        saved = int(value)
    elif action == 'read':
        state = value
    elif action == 'intent':
        pass
    elif action == 'position':
        key = 'manual:' + value
        if db.execute('SELECT 1 FROM position WHERE item_id=? AND source_position_key=?', (item, key)).fetchone():
            raise ValueError('position_exists')
        if db.execute('SELECT count(*) FROM position WHERE item_id=?', (item,)).fetchone()[0] >= 12:
            raise ValueError('position_limit')
        position = str(uuid4())
        db.execute('INSERT INTO position(position_id,item_id,source_position_key) VALUES(?,?,?)', (position, item, key))
    else:
        raise ValueError('invalid')
    if not base:
        db.execute('INSERT INTO feed_user(item_id,saved,read_state,revision) VALUES(?,?,?,1)', (item, saved, state))
    elif db.execute('''UPDATE feed_user SET saved=?,read_state=?,revision=revision+1
                       WHERE item_id=? AND revision=?''', (saved, state, item, base)).rowcount != 1:
        raise ValueError('revision_conflict')
    if action == 'intent':
        if value == 'none':
            db.execute('DELETE FROM feed_intent WHERE item_id=?', (item,))
        else:
            db.execute('''INSERT INTO feed_intent(item_id,intent) VALUES(?,?)
                          ON CONFLICT(item_id) DO UPDATE SET intent=excluded.intent''', (item, value))
    result = dict(operationId=op, itemId=str(item), appliedRevision=base + 1, positionId=position)
    db.execute('''INSERT INTO feed_receipt(operation_id,request_digest,item_id,applied_rev,result,applied_at_utc)
                  VALUES(?,?,?,?,?,?)''', (op, digest, item, base + 1, encode(result), datetime.now(timezone.utc).isoformat()))
    return result
