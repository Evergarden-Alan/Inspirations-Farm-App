from .unit_of_work import write

class Conflict(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code

def commit_once(root, command, digest, stamp, mutate, verify=None):
    op = command['operationId']
    with write(root) as db:
        row = db.execute('SELECT request_digest,applied_rev,rule_id FROM schedule_receipt WHERE operation_id=?', (op,)).fetchone()
        if row:
            if row[0] != digest:
                raise Conflict('OPERATION_ID_CONFLICT')
            return dict(operationId=op, state='duplicate', revision=f's{row[1]}', ruleId=row[2])
        current = db.execute('SELECT rev FROM schedule_state WHERE singleton=1').fetchone()[0]
        if command['baseRevision'] != f's{current}':
            raise Conflict('STALE_REVISION')
        rid = mutate(db)
        if verify is not None:
            verify(db)
        changed = db.execute('UPDATE schedule_state SET rev=rev+1 WHERE singleton=1 AND rev=?', (current,))
        if changed.rowcount != 1:
            raise Conflict('STALE_REVISION')
        db.execute('INSERT INTO schedule_receipt VALUES(?,?,?,?,?,?)',
                   (op, digest, current + 1, rid, command['action'], stamp))
        return dict(operationId=op, state='committed', revision=f's{current + 1}', ruleId=rid)
