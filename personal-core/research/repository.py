"""Research batch ingestion into SQLite (C2, single-writer transaction)."""
from contextlib import closing
from datetime import datetime, timezone
from .batch import _canonical
from .identity import notification_target, reports_target, resolve
from .types import payload_json
from farm_core.store import connect
from farm_core.unit_of_work import write


def _iso_now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _edition_parts(edition):
    prefix, rest = edition.split(':', 1)
    if prefix == 'arxiv':
        import re
        match = re.fullmatch(r'(.+)v([1-9][0-9]*)', rest)
        if not match:
            raise ValueError('invalid_edition')
        return match.group(1), int(match.group(2))
    return rest, 1


def _work_keys(db):
    return {(row[0], row[1]): row[2] for row in db.execute('SELECT ns,value,wid FROM rs_key')}


def _verified_edges(db):
    edges = set()
    for kind, basis, src_wid, dst_wid in db.execute('''
            SELECT r.kind, r.basis, sv.wid, dv.wid FROM rs_relation r
            JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst'''):
        if kind in ('preprintOf', 'reports', 'corrects'):
            src_keys = [tuple(k) for k in db.execute('SELECT ns,value FROM rs_key WHERE wid=?', (src_wid,))]
            dst_keys = [tuple(k) for k in db.execute('SELECT ns,value FROM rs_key WHERE wid=?', (dst_wid,))]
            for sk in src_keys:
                for dk in dst_keys:
                    edges.add((sk, dk, kind))
    return edges


def _work_for(db, key):
    row = db.execute('SELECT wid FROM rs_key WHERE ns=? AND value=?', key).fetchone()
    return row[0] if row else None


def _ensure_work(db, candidate, *, now):
    """Resolve identity and return (wid, action). Creates work when new."""
    key_to_work = _work_keys(db)
    candidate_edges = set()
    for kind, target in candidate.get('relations') or ():
        if kind == 'preprintOf' and tuple(target) in key_to_work:
            for own_key in candidate['keys']:
                candidate_edges.add((tuple(own_key), tuple(target), kind))
    edge_keys = {(k[0], k[1], k[2]) for k in db.execute(
        'SELECT sv_work.ns, sv_work.value, r.kind FROM rs_relation r '
        'JOIN rs_version sv ON sv.vid=r.src JOIN rs_key sv_work ON sv_work.wid=sv.wid '
        'JOIN rs_version dv ON dv.vid=r.dst JOIN rs_key dv_work ON dv_work.wid=dv.wid '
        "WHERE r.kind IN ('preprintOf','reports','corrects')")}
    # expand edges by all key pairs between works
    edges = set()
    for kind, src_wid, dst_wid in db.execute(
            'SELECT r.kind, sv.wid, dv.wid FROM rs_relation r '
            'JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst'):
        if kind not in ('preprintOf', 'reports', 'corrects'):
            continue
        for sk in db.execute('SELECT ns,value FROM rs_key WHERE wid=?', (src_wid,)):
            for dk in db.execute('SELECT ns,value FROM rs_key WHERE wid=?', (dst_wid,)):
                edges.add((tuple(sk), tuple(dk), kind))
    from .types import Candidate
    obj = Candidate(source=candidate['source'], keys=[tuple(k) for k in candidate['keys']],
                    edition=candidate['edition'], payload=candidate['payload'],
                    relations=[(kind, tuple(target)) for kind, target in candidate['relations']],
                    level=candidate['level'])
    action, wid = resolve(obj, key_to_work, edges | candidate_edges)
    if action == 'reject':
        raise ValueError('identity_conflict')
    if action in ('new', 'review'):
        wid = f'work-{__import__("uuid").uuid4()}'
        kind = 'news' if obj.source == 'mit-news' or candidate['edition'].startswith('news:') else 'paper'
        db.execute('INSERT INTO rs_work(wid,kind,created) VALUES(?,?,?)', (wid, kind, now))
    # attach trusted keys to the resolved work; conflicting key ownership was rejected above
    for ns, value in candidate['keys']:
        existing = _work_for(db, (ns, value))
        if existing is None:
            db.execute('INSERT INTO rs_key(ns,value,wid) VALUES(?,?,?)', (ns, value, wid))
        elif existing != wid:
            raise ValueError('identity_conflict')
    return wid, action, obj


def _edition_rank(edition):
    if edition.startswith('doi:'):
        base_rank = 2
        version = 0
    elif edition.startswith('arxiv:'):
        base_rank = 1
        tail = edition.rsplit('v', 1)
        try:
            version = int(tail[1]) if len(tail) == 2 else 0
        except ValueError:
            version = 0
    else:
        base_rank = 0
        version = 0
    return base_rank, version


def _current_version(db, wid):
    rows = db.execute('''SELECT vid,edition,revision,level,status,payload_json,digest
        FROM rs_version WHERE wid=?''', (wid,)).fetchall()
    if not rows:
        return None
    def rank(row):
        status_rank = {'active': 0, 'check': 1, 'withdrawn': 2}.get(row[4], 3)
        base, version = _edition_rank(row[1])
        return (status_rank, -base, -version, -row[2], row[0])
    rows.sort(key=rank)
    return rows[0]


def _resolve_relations(db, candidate_obj, wid, *, now):
    """Store explicit relations once both sides have works; otherwise skip (replayed later)."""
    for kind, target in candidate_obj.relations:
        target_wid = _work_for(db, target)
        if target_wid is None or target_wid == wid:
            continue
        src_vid = _current_version(db, wid)
        dst_vid = _current_version(db, target_wid)
        if not src_vid or not dst_vid:
            continue
        basis = _relation_basis(candidate_obj, kind, target)
        db.execute(
            'INSERT OR IGNORE INTO rs_relation(src,dst,kind,basis) VALUES(?,?,?,?)',
            (src_vid[0], dst_vid[0], kind, basis))


def _relation_basis(candidate_obj, kind, target):
    meta = payload_json(candidate_obj).get('metadata') or {}
    for notice in meta.get('notifications') or []:
        if notice.get('target') == target[1] and notice.get('kind') in ('retraction', 'correction'):
            return f"{notice['basis']}:{notice['kind']}"
    return f"source:{candidate_obj.source}:{kind}"


def _apply_candidates(db, batch):
    now = _iso_now()
    seen_versions = []
    ordered = sorted(batch['candidates'], key=lambda c: (
        any(kind == 'preprintOf' for kind, _ in (c.get('relations') or [])), c['edition']))
    for candidate in ordered:
        wid, action, obj = _ensure_work(db, candidate, now=now)
        edition, revision = _edition_parts(candidate['edition'])
        existing = db.execute(
            'SELECT vid,revision,payload_json,digest FROM rs_version WHERE wid=? AND edition=? ORDER BY revision DESC LIMIT 1',
            (wid, candidate['edition'])).fetchone()
        payload_digest = __import__('hashlib').sha256(
            _canonical(candidate['payload']).encode('utf-8')).hexdigest()
        if existing is not None:
            vid = existing[0]
            if existing[3] != payload_digest:
                # Same edition with different content: new revision (correction/erratum).
                next_rev = db.execute('SELECT coalesce(max(revision),0)+1 FROM rs_version WHERE wid=? AND edition=?',
                                      (wid, candidate['edition'])).fetchone()[0]
                vid = f'version-{__import__("uuid").uuid4()}'
                db.execute('''INSERT INTO rs_version(vid,wid,edition,revision,level,status,payload_json,digest)
                    VALUES(?,?,?,?,?,?,?,?)''',
                    (vid, wid, candidate['edition'], next_rev, candidate['level'], 'active',
                     _canonical(candidate['payload']), payload_digest))
            else:
                # Same content: reuse only when it matches the current version; A->B->A keeps history.
                current = _current_version(db, wid)
                if current is not None and current[5] == _canonical(candidate['payload']):
                    vid = current[0]
                else:
                    next_rev = db.execute('SELECT coalesce(max(revision),0)+1 FROM rs_version WHERE wid=? AND edition=?',
                                          (wid, candidate['edition'])).fetchone()[0]
                    vid = f'version-{__import__("uuid").uuid4()}'
                    db.execute('''INSERT INTO rs_version(vid,wid,edition,revision,level,status,payload_json,digest)
                        VALUES(?,?,?,?,?,?,?,?)''',
                        (vid, wid, candidate['edition'], next_rev, candidate['level'], 'active',
                         _canonical(candidate['payload']), payload_digest))
        else:
            vid = f'version-{__import__("uuid").uuid4()}'
            db.execute('''INSERT INTO rs_version(vid,wid,edition,revision,level,status,payload_json,digest)
                VALUES(?,?,?,?,?,?,?,?)''',
                (vid, wid, candidate['edition'], 1, candidate['level'], 'active',
                 _canonical(candidate['payload']), payload_digest))
            _ = revision
        seen_versions.append((wid, vid, candidate, action, obj))
        _resolve_relations(db, obj, wid, now=now)
    # Second pass: relation between two candidates both created in this batch.
    for wid, vid, candidate, action, obj in seen_versions:
        _resolve_relations(db, obj, wid, now=now)
    return seen_versions


def result_placeholder(batch):
    return {
        'rid': batch['rid'], 'status': batch['status'],
        'accepted': batch['report']['accepted'], 'rejected': batch['report']['rejected'],
        'watermark': batch['watermark'],
    }


def _result_from_run(report_json, status, watermark, rid):
    import json
    report = json.loads(report_json)
    if 'result' in report:
        return report['result']
    return {'rid': rid, 'status': status,
            'accepted': report.get('accepted', 0), 'rejected': report.get('rejected', 0),
            'watermark': watermark}


def _check_watermark(db, batch):
    if batch['status'] != 'ok' or batch['watermark'] is None:
        return
    row = db.execute('''SELECT max(watermark) FROM rs_run
        WHERE source=? AND scope=? AND status='ok' AND watermark IS NOT NULL''',
        (batch['source'], batch['scope'])).fetchone()
    latest = row[0] if row else None
    if latest is not None and batch['watermark'] < latest:
        raise ValueError('stale_watermark')


def _payload_doi(payload_json):
    try:
        import json
        meta = (json.loads(payload_json) or {}).get('metadata') or {}
    except Exception:
        return None
    value = meta.get('doi')
    return value if isinstance(value, str) and value else None


def _merge_works(db, keep_wid, other_wid):
    if keep_wid == other_wid:
        return
    db.execute('UPDATE rs_key SET wid=? WHERE wid=?', (keep_wid, other_wid))
    db.execute('UPDATE rs_version SET wid=? WHERE wid=?', (keep_wid, other_wid))
    db.execute('UPDATE rs_library SET wid=? WHERE wid=? AND NOT EXISTS (SELECT 1 FROM rs_library WHERE wid=?)',
               (keep_wid, other_wid, keep_wid))
    if db.execute('SELECT 1 FROM rs_library WHERE wid=?', (other_wid,)).fetchone():
        db.execute('DELETE FROM rs_library WHERE wid=?', (other_wid,))
    db.execute('DELETE FROM rs_work WHERE wid=?', (other_wid,))


def _reconcile_works(db):
    """Group preprint/published works that share a verified DOI metadata link."""
    rows = db.execute('SELECT vid,wid,payload_json FROM rs_version').fetchall()
    for vid, wid, payload_json in rows:
        doi = _payload_doi(payload_json)
        if not doi:
            continue
        target = db.execute("SELECT wid FROM rs_key WHERE ns='doi' AND value=? AND wid<>?", (doi, wid)).fetchone()
        if target is None:
            continue
        keep = target[0] if db.execute("SELECT 1 FROM rs_key WHERE ns='doi' AND value=? AND wid=?", (doi, target[0])).fetchone() else wid
        if keep != wid:
            _merge_works(db, keep, wid)
            break


def _reconcile_notices(db):
    """Re-evaluate stored verified notifications against current works (order independent)."""
    import json
    rows = db.execute('SELECT vid,wid,payload_json FROM rs_version ORDER BY vid').fetchall()
    for src_vid, src_wid, payload_json in rows:
        meta = (json.loads(payload_json) or {}).get('metadata') or {}
        for notice in meta.get('notifications') or []:
            if not notice.get('verified'):
                continue
            kind = notice.get('kind')
            if kind not in ('retraction', 'correction'):
                continue
            target_key = ('doi', notice.get('target'))
            target_wid = _work_for(db, target_key)
            if not target_wid or target_wid == src_wid:
                continue
            target = _current_version(db, target_wid)
            if target is None:
                continue
            basis = f"{notice.get('basis', 'source')}:{kind}"
            db.execute('INSERT OR IGNORE INTO rs_relation(src,dst,kind,basis) VALUES(?,?,?,?)',
                       (src_vid, target[0], 'corrects', basis))
            if kind == 'retraction':
                db.execute("UPDATE rs_version SET status='" + "withdrawn" + "' WHERE vid=?", (target[0],))


def ingest(root, batch):
    rid = batch['rid']
    with closing(connect(root)) as reader:
        reader.execute('BEGIN')
        try:
            existing = reader.execute('SELECT digest,report_json,status,watermark FROM rs_run WHERE rid=?', (rid,)).fetchone()
            if existing:
                if existing[0] != batch['digest']:
                    raise ValueError('run_conflict')
                return _result_from_run(existing[1], existing[2], existing[3], rid)
            _check_watermark(reader, batch)
        finally:
            reader.execute('ROLLBACK')
    with write(root) as db:
        existing = db.execute('SELECT digest,report_json,status,watermark FROM rs_run WHERE rid=?', (rid,)).fetchone()
        if existing:
            if existing[0] != batch['digest']:
                raise ValueError('run_conflict')
            return _result_from_run(existing[1], existing[2], existing[3], rid)
        _check_watermark(db, batch)
        db.execute('''INSERT INTO rs_run(rid,source,scope,started,ended,status,watermark,digest,report_json)
            VALUES(?,?,?,?,?,?,?,?,?)''',
            (rid, batch['source'], batch['scope'], batch['started'], batch['ended'],
             batch['status'], batch['watermark'], batch['digest'],
             _canonical(dict(batch['report'], result=result_placeholder(batch)))))
        seen_versions = _apply_candidates(db, batch)
        for wid, vid, candidate, action, obj in seen_versions:
            db.execute('INSERT OR IGNORE INTO rs_seen(rid,vid) VALUES(?,?)', (rid, vid))
        _reconcile_works(db)
        _reconcile_notices(db)
    return result_placeholder(batch)


def verified_notifications(root, wid):
    """List verified correction/retraction notices pointing at a work's versions."""
    out = []
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            rows = db.execute('''SELECT r.kind, r.basis, sv.edition FROM rs_relation r
                JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst
                WHERE dv.wid=? AND r.kind='corrects' ORDER BY r.basis''', (wid,)).fetchall()
        finally:
            db.execute('ROLLBACK')
    for kind, basis, edition in rows:
        notice = 'retraction' if 'retraction' in basis else 'correction' if 'correction' in basis else 'unknown'
        out.append({'kind': notice, 'basis': basis, 'sourceEdition': edition})
    return out


def current_version(root, wid):
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            if isinstance(wid, str):
                row = _current_version(db, wid)
            else:
                row = _current_version(db, wid)
        finally:
            db.execute('ROLLBACK')
    if row is None:
        raise KeyError('work_not_found')
    return {
        'vid': row[0], 'edition': row[1], 'revision': row[2], 'level': row[3],
        'status': row[4], 'payload': __import__('json').loads(row[5]), 'digest': row[6],
    }
