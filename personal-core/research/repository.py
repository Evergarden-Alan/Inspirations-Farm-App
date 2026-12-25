"""Research batch ingestion into SQLite (C2, single-writer transaction)."""
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from uuid import uuid4

from .batch import _canonical
from .projection import public_fields
from .types import payload_json
from farm_core.store import connect
from farm_core.unit_of_work import write


def _uuid():
    return str(uuid4())


def _iso_now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _work_for(db, key):
    row = db.execute('SELECT wid FROM rs_key WHERE ns=? AND value=?', key).fetchone()
    return row[0] if row else None


def _work_keys(db):
    return {(row[0], row[1]): row[2] for row in db.execute('SELECT ns,value,wid FROM rs_key')}


def _all_internal(db):
    out = {}
    for (report_json,) in db.execute('SELECT report_json FROM rs_run ORDER BY ended, rid'):
        try:
            report = json.loads(report_json)
        except (TypeError, ValueError):
            continue
        internal = report.get('internal') if isinstance(report, dict) else None
        if isinstance(internal, dict):
            for edition, meta in internal.items():
                if isinstance(meta, dict):
                    out[edition] = meta
    return out


def _work_internal(db, db_internal):
    out = {}
    for wid, edition in db.execute('SELECT wid,edition FROM rs_version ORDER BY wid,edition'):
        meta = db_internal.get(edition)
        if isinstance(meta, dict):
            current = out.setdefault(wid, {})
            for key, value in meta.items():
                if key not in current:
                    current[key] = value
    return out


def _find_target(db, key, *, works_internal=None):
    """Resolve a citation target key through own keys, then controlled internal DOI."""
    if not isinstance(key, (list, tuple)) or len(key) != 2:
        return None
    ns, value = key
    wid = _work_for(db, (ns, value))
    if wid is not None:
        return wid
    if ns != 'doi' or not isinstance(value, str) or not value:
        return None
    if works_internal is None:
        works_internal = _work_internal(db, _all_internal(db))
    matches = sorted(w for w, meta in works_internal.items()
                     if isinstance(meta.get('doi'), str) and meta['doi'] == value)
    return matches[0] if len(matches) == 1 else None


def _work_doi_links(db, db_internal):
    """Map explicit DOI links (verified preprint relations) to existing works.

    A DOI merely present in metadata or a string found elsewhere is not
    evidence; only a stored explicit preprintOf relation targeting that DOI.
    """
    links = {}
    for wid, edition in db.execute('SELECT wid,edition FROM rs_version ORDER BY wid,edition'):
        meta = db_internal.get(edition)
        if not isinstance(meta, dict):
            continue
        for entry in meta.get('relations') or ():
            if (not isinstance(entry, (list, tuple)) or len(entry) != 2
                    or entry[0] != 'preprintOf'):
                continue
            target = entry[1]
            if (isinstance(target, (list, tuple)) and len(target) == 2
                    and target[0] == 'doi' and isinstance(target[1], str) and target[1]):
                links.setdefault(target[1], set()).add(wid)
    return links


def _verified_edges(db):
    edges = set()
    for kind, src_wid, dst_wid in db.execute(
            'SELECT r.kind, sv.wid, dv.wid FROM rs_relation r '
            'JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst'):
        if kind not in ('preprintOf', 'reports', 'corrects'):
            continue
        for sk in db.execute('SELECT ns,value FROM rs_key WHERE wid=?', (src_wid,)):
            for dk in db.execute('SELECT ns,value FROM rs_key WHERE wid=?', (dst_wid,)):
                edges.add((tuple(sk), tuple(dk), kind))
    return edges


def _resolve_identity(db, candidate, internal, *, now, db_internal, existing_works):
    """Resolve a candidate to a work without moving any existing work row.

    Returns (wid, action, pending_link). Existing works are never moved; when
    both sides already have own works, the own-key work keeps its id and a
    pending candidate relation is recorded for review. When one end is already
    established and the same edition later carries extra trusted keys, the new
    unoccupied keys bind to the existing work so later records can find it.
    """
    own_keys = [tuple(k) for k in candidate['keys']]
    key_to_work = _work_keys(db)
    hits = sorted({key_to_work[key] for key in own_keys if key in key_to_work})
    if len(hits) > 1:
        raise ValueError('identity_conflict')
    own = hits[0] if hits else None
    linked = set()
    for rel_kind, target in candidate.get('relations') or ():
        if rel_kind != 'preprintOf':
            continue
        target = tuple(target)
        target_wid = _find_target(db, target, works_internal=existing_works)
        if target_wid is not None:
            linked.add(target_wid)
    if candidate['edition'].startswith('doi:'):
        evidence = _work_doi_links(db, db_internal)
        for ns, value in candidate['keys']:
            if ns != 'doi' or not isinstance(value, str):
                continue
            for other_wid in evidence.get(value, ()):
                if other_wid != own:
                    linked.add(other_wid)
    if own is not None:
        pending = None
        for other in sorted(w for w in linked if w != own):
            pending = ('candidate', other)
            break
        # Confirm every trusted same-edition key before binding anything: an
        # occupied key owned by another work is an identity conflict, not a
        # partial key update.
        for ns, value in own_keys:
            existing = key_to_work.get((ns, value))
            if existing is not None and existing != own:
                raise ValueError('identity_conflict')
        for ns, value in own_keys:
            if key_to_work.get((ns, value)) is None:
                db.execute('INSERT INTO rs_key(ns,value,wid) VALUES(?,?,?)', (ns, value, own))
        return own, 'attach', pending
    if len(linked) == 1:
        wid = next(iter(linked))
        action = 'attach'
    elif len(linked) > 1:
        raise ValueError('identity_conflict')
    else:
        wid = _uuid()
        action = 'new'
    # Validate all keys before creating the work row so a conflict leaves no
    # partial identity behind when the row is isolated.
    own_set = set(own_keys)
    for ns, value in own_keys:
        existing = key_to_work.get((ns, value))
        if existing is not None and existing != wid:
            raise ValueError('identity_conflict')
    if action == 'new':
        kind = 'news' if candidate['source'] == 'mit-news' or candidate['edition'].startswith('news:') else 'paper'
        db.execute('INSERT INTO rs_work(wid,kind,created) VALUES(?,?,?)', (wid, kind, now))
    for ns, value in own_keys:
        if key_to_work.get((ns, value)) is None:
            db.execute('INSERT INTO rs_key(ns,value,wid) VALUES(?,?,?)', (ns, value, wid))
    return wid, action, None


def _edition_rank(edition):
    if edition.startswith('doi:'):
        return 2, 0
    if edition.startswith('arxiv:'):
        tail = edition.rsplit('v', 1)
        try:
            version = int(tail[1]) if len(tail) == 2 else 0
        except ValueError:
            version = 0
        return 1, version
    return 0, 0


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


def _notice_basis(meta):
    for notice in meta.get('notifications') or []:
        if not isinstance(notice, dict) or notice.get('verified') is not True:
            continue
        kind = notice.get('kind')
        if kind not in ('correction', 'retraction'):
            continue
        if notice.get('target'):
            return f"{notice.get('basis', 'source')}:{kind}", kind, notice.get('target')
    return None, None, None


def _apply_candidates(db, batch):
    now = _iso_now()
    seen_versions = []
    issues = []
    rejected_editions = set()
    db_internal = _all_internal(db)
    ordered = sorted(batch['candidates'], key=lambda c: (
        any(kind == 'preprintOf' for kind, _ in (c.get('relations') or [])), c['edition']))
    for candidate in ordered:
        internal = dict(db_internal.get(candidate['edition']) or {})
        raw_meta = (candidate.get('payload') or {}).get('metadata') or {}
        if isinstance(raw_meta, dict):
            internal.update(raw_meta)
        merged_internal = internal
        try:
            wid, action, pending = _resolve_identity(
                db, candidate, merged_internal, now=now, db_internal=db_internal,
                existing_works=_work_internal(db, db_internal))
            public_payload = public_fields(candidate['payload'])
            payload_text = _canonical(public_payload)
            payload_digest = hashlib.sha256(payload_text.encode('utf-8')).hexdigest()
            existing = db.execute(
                'SELECT vid,revision,payload_json,digest FROM rs_version WHERE wid=? AND edition=? ORDER BY revision DESC LIMIT 1',
                (wid, candidate['edition'])).fetchone()
            if existing is not None and existing[3] == payload_digest:
                vid = existing[0]
            else:
                next_rev = 1 if existing is None else db.execute(
                    'SELECT coalesce(max(revision),0)+1 FROM rs_version WHERE wid=? AND edition=?',
                    (wid, candidate['edition'])).fetchone()[0]
                vid = _uuid()
                db.execute(
                    "INSERT INTO rs_version(vid,wid,edition,revision,level,status,payload_json,digest) "
                    "VALUES(?,?,?,?,?,?,?,?)",
                    (vid, wid, candidate['edition'], next_rev, candidate['level'], 'active',
                     payload_text, payload_digest))
        except ValueError as err:
            if str(err) != 'identity_conflict':
                raise
            issues.append([1, 'identity_conflict'])
            rejected_editions.add(candidate['edition'])
            continue
        seen_versions.append((wid, vid, candidate, action, merged_internal, pending))
    for wid, vid, candidate, action, internal, pending in seen_versions:
        if pending:
            target_version = _current_version(db, pending[1])
            if target_version is not None:
                db.execute('INSERT OR IGNORE INTO rs_relation(src,dst,kind,basis) VALUES(?,?,?,?)',
                           (vid, target_version[0], 'candidate', f"source:{candidate['source']}:link"))
        for kind, target in candidate.get('relations') or ():
            works_internal = _work_internal(db, db_internal)
            target_wid = _find_target(db, tuple(target), works_internal=works_internal)
            if target_wid is None or target_wid == wid:
                continue
            if kind == 'preprintOf' and pending and pending[1] == target_wid:
                continue
            src = db.execute('SELECT vid FROM rs_version WHERE vid=?', (vid,)).fetchone()
            dst = _current_version(db, target_wid)
            if not src or not dst:
                continue
            if kind == 'corrects':
                basis, _k, _t = _notice_basis(internal)
                if not basis:
                    continue
            else:
                basis = f"source:{candidate['source']}:{kind}"
            db.execute('INSERT OR IGNORE INTO rs_relation(src,dst,kind,basis) VALUES(?,?,?,?)',
                       (src[0], dst[0], kind, basis))
    for edition in rejected_editions:
        db_internal.pop(edition, None)
    _link_pending_notices(db, db_internal)
    _link_pending_relations(db, db_internal)
    return seen_versions, issues, rejected_editions


def _record_relations_internal(db, batch):
    """Persist explicit source relations privately so late-arriving targets can link."""
    if not batch.get('candidates'):
        return
    rid = batch['rid']
    row = db.execute('SELECT report_json FROM rs_run WHERE rid=?', (rid,)).fetchone()
    if row is None:
        return
    report = json.loads(row[0])
    internal = report.setdefault('internal', {})
    for candidate in batch['candidates']:
        relations = candidate.get('relations') or ()
        if not relations:
            continue
        meta = internal.setdefault(candidate['edition'], {})
        existing = meta.setdefault('relations', [])
        for kind, target in relations:
            entry = [kind, [str(target[0]), str(target[1])]]
            if entry not in existing:
                existing.append(entry)
    db.execute('UPDATE rs_run SET report_json=? WHERE rid=?', (_canonical(report), rid))


def _link_pending_relations(db, db_internal=None):
    if db_internal is None:
        db_internal = _all_internal(db)
    works_internal = _work_internal(db, db_internal)
    for edition, meta in sorted(db_internal.items()):
        for entry in meta.get('relations') or ():
            if not isinstance(entry, (list, tuple)) or len(entry) != 2:
                continue
            kind, target = entry
            if kind not in ('reports', 'preprintOf'):
                continue
            if not isinstance(target, (list, tuple)) or len(target) != 2:
                continue
            src_row = db.execute(
                'SELECT vid,wid FROM rs_version WHERE edition=? ORDER BY revision DESC LIMIT 1',
                (edition,)).fetchone()
            if src_row is None:
                continue
            target_wid = _find_target(db, tuple(target), works_internal=works_internal)
            if target_wid is None or target_wid == src_row[1]:
                continue
            dst = _current_version(db, target_wid)
            if dst is None:
                continue
            if kind == 'preprintOf' and src_row[1] != target_wid:
                # identity was already resolved without this edge; keep display evidence only
                continue
            already = db.execute(
                "SELECT 1 FROM rs_relation r JOIN rs_version sv ON sv.vid=r.src "
                "JOIN rs_version dv ON dv.vid=r.dst WHERE r.kind=? AND sv.wid=? AND dv.wid=? LIMIT 1",
                (kind, src_row[1], target_wid)).fetchone()
            if already:
                continue
            db.execute('INSERT OR IGNORE INTO rs_relation(src,dst,kind,basis) VALUES(?,?,?,?)',
                       (src_row[0], dst[0], kind, f"source:{_source_for_edition(edition)}:{kind}"))


def _source_for_edition(edition):
    prefix = edition.split(':', 1)[0]
    if prefix == 'news' and 'mit-news' in edition:
        return 'mit-news'
    return prefix


def _link_pending_notices(db, db_internal=None):
    if db_internal is None:
        db_internal = _all_internal(db)
    for edition, meta in db_internal.items():
        basis, kind, target = _notice_basis(meta)
        if not basis or not target:
            continue
        target_wid = _find_target(db, ('doi', target),
                                  works_internal=_work_internal(db, db_internal))
        if target_wid is None:
            continue
        src_row = db.execute(
            'SELECT vid,wid FROM rs_version WHERE edition=? ORDER BY revision DESC LIMIT 1', (edition,)).fetchone()
        if not src_row or src_row[1] == target_wid:
            continue
        dst = _current_version(db, target_wid)
        if dst is None:
            continue
        already = db.execute(
            "SELECT 1 FROM rs_relation r JOIN rs_version sv ON sv.vid=r.src "
            "JOIN rs_version dv ON dv.vid=r.dst WHERE r.kind='corrects' "
            "AND sv.wid=? AND dv.wid=? LIMIT 1", (src_row[1], target_wid)).fetchone()
        if already:
            continue
        db.execute('INSERT OR IGNORE INTO rs_relation(src,dst,kind,basis) VALUES(?,?,?,?)',
                   (src_row[0], dst[0], 'corrects', basis))


def result_placeholder(batch):
    return {
        'rid': batch['rid'], 'status': batch['status'],
        'accepted': batch['report']['accepted'], 'rejected': batch['report']['rejected'],
        'watermark': batch['watermark'],
    }


def _result_from_run(report_json, status, watermark, rid):
    report = json.loads(report_json)
    if 'result' in report:
        return report['result']
    return {'rid': rid, 'status': status,
            'accepted': report.get('accepted', 0), 'rejected': report.get('rejected', 0),
            'watermark': watermark}


def _check_watermark(db, batch):
    if batch['status'] != 'ok' or batch['watermark'] is None:
        return
    row = db.execute(
        "SELECT max(watermark) FROM rs_run WHERE source=? AND scope=? AND status='ok' AND watermark IS NOT NULL",
        (batch['source'], batch['scope'])).fetchone()
    latest = row[0] if row else None
    if latest is not None and batch['watermark'] < latest:
        raise ValueError('stale_watermark')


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
        report = dict(batch['report'])
        internal = dict(batch.get('internal') or {})
        report['internal'] = internal
        result = result_placeholder(batch)
        report['result'] = result
        db.execute(
            "INSERT INTO rs_run(rid,source,scope,started,ended,status,watermark,digest,report_json) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (rid, batch['source'], batch['scope'], batch['started'], batch['ended'],
             batch['status'], batch['watermark'], batch['digest'], _canonical(report)))
        _record_relations_internal(db, batch)
        seen_versions, isolated, rejected_editions = _apply_candidates(db, batch)
        final_status = batch['status']
        final_watermark = batch['watermark']
        if isolated:
            count = len(isolated)
            result['accepted'] = max(0, result['accepted'] - count)
            result['rejected'] = result['rejected'] + count
            report['accepted'] = result['accepted']
            report['rejected'] = result['rejected']
            issues = list(report.get('issues') or []) + isolated
            report['issues'] = issues[:100]
            report['issueCount'] = int(report.get('issueCount', 0)) + count
            # Re-determine final batch status after identity isolation:
            # all rejected -> failed; valid neighbours -> partial; neither may
            # advance the complete watermark.
            if final_status == 'ok':
                final_status = 'partial' if result['accepted'] > 0 else 'failed'
            final_watermark = None
            result['status'] = final_status
            result['watermark'] = None
            report['status'] = final_status
            report['watermark'] = None
            report['result'] = result
            for edition in rejected_editions:
                internal.pop(edition, None)
            # Persist the final status/watermark on the run row and the report.
            db.execute(
                'UPDATE rs_run SET status=?, watermark=?, report_json=? WHERE rid=?',
                (final_status, final_watermark, _canonical(report), rid))
        for wid, vid, candidate, action, internal_meta, pending in seen_versions:
            db.execute('INSERT OR IGNORE INTO rs_seen(rid,vid) VALUES(?,?)', (rid, vid))
    return result


def verified_notifications(root, wid):
    out = []
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            rows = db.execute(
                "SELECT r.kind, r.basis, sv.edition FROM rs_relation r "
                "JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst "
                "WHERE dv.wid=? AND r.kind='corrects' ORDER BY r.basis", (wid,)).fetchall()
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
            row = _current_version(db, wid)
        finally:
            db.execute('ROLLBACK')
    if row is None:
        raise KeyError('work_not_found')
    return {
        'vid': row[0], 'edition': row[1], 'revision': row[2], 'level': row[3],
        'status': row[4], 'payload': json.loads(row[5]), 'digest': row[6],
    }
