from contextlib import closing
from datetime import datetime, timezone
import json
from farm_core.store import connect
from farm_core.unit_of_work import write
from .batch import encode, prepare
from .digest import deadline


def _check(db, seal, fingerprint):
    old = db.execute('SELECT digest,result FROM feed_run WHERE run_id=?', (seal.run_id,)).fetchone()
    if old:
        if old[0] != fingerprint:
            raise ValueError('run_conflict')
        return json.loads(old[1]), None
    mark = db.execute("SELECT coalesce(max(seq),0) FROM feed_run WHERE source='jobs-v1'").fetchone()[0]
    if seal.seq <= mark:
        raise ValueError('stale_sequence')
    return None, mark


def _plan(db, items, matches):
    changes = []
    for key, item in items.items():
        old = db.execute('''SELECT i.item_id,i.revision,r.payload FROM feed_item i
            JOIN feed_revision r USING(item_id,revision) WHERE i.kind='job' AND i.source_key=?''', (key,)).fetchone()
        identity, rev, before = old or (None, 0, None)
        first = item['firstSeenDate']
        if before:
            first = min(first, json.loads(before)['firstSeenDate'])
        kind, day = deadline(item['deadlineRaw'])
        payload = encode(dict(item, firstSeenDate=first, deadlineKind=kind, deadlineDate=day))
        evidence = encode(matches[key]) if key in matches else None
        changes.append((key, identity, rev, payload if payload != before else None, evidence))
    return changes


def ingest(root, seal, ledger, report, *, timeout=1.0):
    fingerprint, items, matches, issues, status = prepare(seal, ledger, report)
    with closing(connect(root, timeout=timeout)) as reader:
        reader.execute('BEGIN')
        result, base = _check(reader, seal, fingerprint)
        if result is not None:
            return result
        changes = _plan(reader, items, matches)
    run = seal.run_id
    result = dict(runId=run, status=status, delivery=seal.delivery, observed=len(changes),
                  inserted=sum(c[1] is None for c in changes),
                  revised=sum(c[1] is not None and c[3] is not None for c in changes),
                  reported=len(matches), issues=len(issues))
    receipt = encode(result)
    with write(root, timeout=timeout) as db:
        replay, mark = _check(db, seal, fingerprint)
        if replay is not None:
            return replay
        if base != mark:
            raise ValueError('retry_snapshot')
        db.execute('''INSERT INTO feed_run(run_id,source,seq,report_day,digest,ledger_hash,report_hash,
            imported_at,coverage_ok,coverage_total,status,delivery_status,result)
            VALUES(?,'jobs-v1',?,?,?,?,?,?,?,?,?,?,?)''',
            (run, seal.seq, seal.day, fingerprint, seal.ledger_hash, seal.report_hash,
             datetime.now(timezone.utc).isoformat(), seal.ok, seal.total, status, seal.delivery, receipt))
        for key, identity, rev, payload, evidence in changes:
            if identity is None:
                identity = db.execute('''INSERT INTO feed_item(kind,source_key,source_url,revision)
                    VALUES('job',?,?,1)''', (key, key)).lastrowid
            elif payload is not None:
                if db.execute('UPDATE feed_item SET revision=revision+1 WHERE item_id=? AND revision=?',
                              (identity, rev)).rowcount != 1:
                    raise ValueError('retry_snapshot')
            elif not db.execute('SELECT 1 FROM feed_item WHERE item_id=? AND revision=?', (identity, rev)).fetchone():
                raise ValueError('retry_snapshot')
            if payload is not None:
                rev += 1
                db.execute('INSERT INTO feed_revision VALUES(?,?,?,?)', (identity, rev, run, payload))
            db.execute('INSERT INTO feed_observation VALUES(?,?,?,?)', (run, identity, rev, evidence))
        db.executemany('INSERT INTO feed_issue VALUES(?,?,?,?)', ((run, *issue) for issue in issues))
    return result
