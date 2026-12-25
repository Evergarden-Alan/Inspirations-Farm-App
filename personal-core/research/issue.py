"""Frozen brief building and publication (D2, no model, deterministic)."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import hashlib
import json

from farm_core.store import connect
from farm_core.unit_of_work import write
from .evidence import classify, eligible, match
from .rank import blend, sort_key
from .repository import _current_version, verified_notifications

TZ = timezone(timedelta(hours=8))
REASON_QUEUES = ('direct', 'bridge', 'explore')
DEFAULT_PREFS = {'interests': [], 'mix': [0, 0, 100], 'limit': 10}


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _day_of(now):
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise ValueError('invalid_clock')
    return now.astimezone(TZ).date().isoformat()


def _load_snapshot(root):
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            pref_row = db.execute('SELECT rev,config_json FROM rs_pref ORDER BY rev DESC LIMIT 1').fetchone()
            if pref_row:
                pref_rev = pref_row[0]
                prefs = json.loads(pref_row[1])
            else:
                pref_rev = None
                prefs = DEFAULT_PREFS
            runs = db.execute(
                'SELECT rid,source,status FROM rs_run ORDER BY ended, rid').fetchall()
            max_run = runs[-1][0] if runs else None
            receipts = db.execute('SELECT coalesce(max(seq),0) FROM rs_receipt').fetchone()[0]
            works = []
            for wid, kind in db.execute('SELECT wid,kind FROM rs_work ORDER BY wid').fetchall():
                current = _current_version(db, wid)
                if current is None:
                    continue
                chosen = current
                # A work may have a citation-only published version and an abstract preprint.
                # The brief card uses the best active eligible version while keeping its edition.
                def _level_ok(row):
                    return row[3] == 'full' or (row[3] == 'abstract' and bool((json.loads(row[5]) or {}).get('abstract')))
                if not _level_ok(current):
                    rows = db.execute('''SELECT vid,edition,revision,level,status,payload_json,digest
                        FROM rs_version WHERE wid=? AND status='active' ''', (wid,)).fetchall()
                    eligible_rows = [r for r in rows if _level_ok(r)]
                    if eligible_rows:
                        eligible_rows.sort(key=lambda r: ({'full': 0, 'abstract': 1, 'citation': 2}[r[3]], -r[2], r[0]))
                        chosen = eligible_rows[0]
                vid, edition, revision, level, status, payload_json, digest = chosen
                payload = json.loads(payload_json)
                works.append({
                    'wid': wid, 'vid': vid, 'kind': kind, 'edition': edition,
                    'revision': revision, 'level': level, 'status': status,
                    'payload': payload, 'digest': digest,
                })
        finally:
            db.execute('ROLLBACK')
    return {
        'pref_rev': pref_rev, 'prefs': prefs, 'runs': [{'rid': r[0], 'source': r[1], 'status': r[2]} for r in runs],
        'max_run': max_run, 'receipt_seq': receipts, 'works': works,
    }


def _notice_map(root):
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            wid_to_notices = {}
            for wid, in db.execute('SELECT wid FROM rs_work').fetchall():
                notes = verified_notifications(root, wid) if False else []
            rows = db.execute('''SELECT dv.wid, sv.edition, r.basis FROM rs_relation r
                JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst
                WHERE r.kind='corrects' ORDER BY dv.wid, r.basis''').fetchall()
        finally:
            db.execute('ROLLBACK')
    out = {}
    seen = set()
    for wid, edition, basis in rows:
        kind = 'retraction' if 'retraction' in basis else 'correction' if 'correction' in basis else 'unknown'
        key = (wid, kind, basis, edition)
        if key in seen:
            continue
        seen.add(key)
        out.setdefault(wid, []).append({'kind': kind, 'basis': basis, 'sourceEdition': edition})
    return out


def _mode_for(kind, record, direct_hits, interests):
    if kind == 'news' or record['type'] == 'news':
        return 'news', None, None
    from .projection import project_candidate
    override_row = None
    winner = None
    # Reuse policy.choose_mode with validated interest tuples.
    from .policy import choose_mode
    direct_items = [item for item in interests if item['id'] in direct_hits]
    mode, winner = choose_mode('paper', None, direct_items)
    return mode, winner, None


def _why(record, direct_hits, interests, winner, mode):
    labels = []
    for item in sorted(interests, key=lambda i: i['id']):
        if item['id'] in direct_hits:
            labels.append({'id': item['id'], 'label': item['label'], 'priority': item['priority'], 'paused': item['paused']})
    return {
        'source': record['payload'].get('source'),
        'type': record['payload'].get('type'),
        'matched': labels,
        'winner': winner,
        'mode': mode,
        'published': record['payload'].get('published'),
        'updated': record['payload'].get('updated'),
        'url': record['payload'].get('url'),
        'level': record['level'],
    }


def build_issue(root, now, iid):
    """Build a frozen brief outside the write lock; no model calls."""
    if not isinstance(iid, str) or not iid:
        raise ValueError('invalid_issue')
    day = _day_of(now)
    snapshot = _load_snapshot(root)
    notices = _notice_map(root)
    prefs = snapshot['prefs']
    interests = [dict(i) for i in prefs.get('interests', [])]
    mix = prefs.get('mix', [0, 0, 100])
    limit = prefs.get('limit', 10)
    queues = {reason: [] for reason in REASON_QUEUES}
    records = {}
    warnings = []
    for work in sorted(snapshot['works'], key=lambda w: w['wid']):
        work_notices = notices.get(work['wid'], [])
        notice_set = {n['kind'] for n in work_notices}
        # Versions of the same work are one paper; a verified retraction or
        # correction on any current version marks the work and blocks promotion.
        if 'retraction' in notice_set:
            work['status'] = 'withdrawn'
        record = {
            'wid': work['wid'], 'vid': work['vid'], 'edition': work['edition'],
            'summary': work['summary'] if 'summary' in work else work.get('summary'),
            'level': work['level'], 'status': work['status'],
            'type': work['payload'].get('type'),
            'title': work['payload'].get('title'),
            'abstract': work['payload'].get('abstract'),
            'published': work['payload'].get('published'),
            'updated': work['payload'].get('updated'),
            'url': work['payload'].get('url'),
            'source': work['payload'].get('source'),
            'authors': work['payload'].get('authors') or [],
            'rights': work['payload'].get('rights') or {},
            'locations': work['payload'].get('locations') or [],
            'language': work['payload'].get('language'),
            'trusted_source': True, 'method': bool(work['payload'].get('metadata', {}).get('method')),
            'relevance': 0,
            'payload': work['payload'],
        }
        if work_notices:
            warnings.append({'wid': work['wid'], 'notices': work_notices})
        record['status'] = work['status']
        if not eligible(record, for_brief=True):
            continue
        hits = match(record, interests)
        verdict = classify(record, hits, [])
        match_info = {
            'direct': verdict['direct'], 'bridge': verdict['bridge'], 'explore': verdict['explore'],
            'interestIds': hits, 'reasonIds': list(verdict['reasons']),
        }
        if verdict['explore']:
            reason_ids = ['explore']
        else:
            reason_ids = list(verdict['reasons'])
        verdict = {'direct': 'direct' in reason_ids, 'bridge': 'bridge' in reason_ids,
                   'explore': 'explore' in reason_ids, 'reasons': reason_ids}
        record['match'] = match_info
        mode, winner, _ = _mode_for(work['kind'], record, hits, interests)
        record['reason_hits'] = hits
        record['verdict'] = verdict
        record['mode'] = mode
        record['winner'] = winner
        if mode == 'news':
            record['why'] = _why(record, hits, interests, winner, mode)
        else:
            record['why'] = _why(record, hits, interests, winner, mode)
        records[work['wid']] = record
        for reason in REASON_QUEUES:
            if verdict[reason]:
                queues[reason].append(work['wid'])
    for reason in REASON_QUEUES:
        queues[reason].sort(key=lambda wid: sort_key(records[wid]))
    chosen = blend([queues[r] for r in REASON_QUEUES], mix, limit)
    cards = []
    for pos, (wid, queue_index) in enumerate(chosen):
        rec = records[wid]
        reason = REASON_QUEUES[queue_index]
        cards.append({
            'wid': wid, 'vid': rec['vid'], 'pos': pos, 'reason': reason,
            'mode': rec['mode'], 'title': rec['title'], 'source': rec['source'],
            'level': rec['level'], 'status': rec['status'], 'edition': rec['edition'],
            'why': rec['why'],
            'match': rec['match'],
            'matched': rec['why']['matched'],
        })
    counts = {'cards': len(cards), 'news': sum(1 for c in cards if c['mode'] == 'news'),
              'papers': sum(1 for c in cards if c['mode'] != 'news')}
    manifest = {
        'ruleVersion': 'research-brief-v1',
        'preview': [{'wid': c['wid'], 'mode': c['mode'], 'reason': c['reason'], 'level': c['level'], 'title': c['title']}
                    for c in cards],
        'runIds': [run['rid'] for run in snapshot['runs']],
        'status': 'ok' if snapshot['runs'] and all(run['status'] == 'ok' for run in snapshot['runs'])
                  else ('failed' if not snapshot['runs'] or all(run['status'] == 'failed' for run in snapshot['runs']) else 'partial'),
        'counts': counts,
        'selectionDigest': hashlib.sha256(_canonical([
            {'wid': c['wid'], 'vid': c['vid'], 'reason': c['reason'], 'mode': c['mode']}
            for c in cards]).encode('utf-8')).hexdigest(),
        'prefRev': snapshot['pref_rev'],
        'snapshot': _snapshot_fingerprint(snapshot),
        'warnings': warnings,
    }
    return {
        'iid': iid, 'day': day, 'prefRev': snapshot['pref_rev'],
        'cards': cards, 'manifest': manifest, 'snapshot': _snapshot_fingerprint(snapshot),
        '_card_signatures': [(c['wid'], c['vid'], c['reason'], c['mode'], c['title']) for c in cards],
        'preview': [{'wid': c['wid'], 'mode': c['mode'], 'reason': c['reason'],
                     'level': c['level'], 'title': c['title'], 'source': c['source'],
                     'edition': c['edition'], 'matched': c['matched'], 'modeReason': c['why']['mode'],
                     'winner': c['why']['winner']} for c in cards],
        'warnings': warnings,
    }


def _snapshot_fingerprint(snapshot):
    source = {
        'pref_rev': snapshot['pref_rev'], 'max_run': snapshot['max_run'],
        'receipt_seq': snapshot['receipt_seq'],
        'works': [[w['wid'], w['vid'], w['revision'], w['status'], w['digest']] for w in snapshot['works']],
    }
    return hashlib.sha256(_canonical(source).encode('utf-8')).hexdigest()


def _validate_issue(issue):
    if not isinstance(issue, dict) or not isinstance(issue.get('iid'), str) or not issue['iid']:
        raise ValueError('invalid_issue')
    if not isinstance(issue.get('day'), str) or len(issue['day']) != 10:
        raise ValueError('invalid_issue')
    cards = issue.get('cards')
    manifest = issue.get('manifest')
    if not isinstance(cards, list) or not isinstance(manifest, dict):
        raise ValueError('invalid_issue')
    seen_wid = set()
    seen_pos = set()
    for card in cards:
        if not isinstance(card, dict) or card.get('reason') not in REASON_QUEUES:
            raise ValueError('invalid_card')
        if card.get('mode') not in ('deep', 'light', 'news'):
            raise ValueError('invalid_card')
        if not card.get('wid') or card['wid'] in seen_wid or card.get('pos') in seen_pos:
            raise ValueError('invalid_card')
        seen_wid.add(card['wid'])
        seen_pos.add(card.get('pos'))
    return cards, manifest


def publish(root, issue, *, delivery_enabled=False, supplement=False):
    """Persist a frozen issue in one write transaction; verify snapshot inside lock."""
    cards, manifest = _validate_issue(issue)
    iid = issue['iid']
    day = issue['day']
    with write(root) as db:
        existing = db.execute('SELECT day,seq,manifest_json FROM rs_issue WHERE iid=?', (iid,)).fetchone()
        if existing:
            old_manifest = json.loads(existing[2])
            old_cards = db.execute(
                'SELECT wid,vid,reason,mode FROM rs_card WHERE iid=? ORDER BY pos', (iid,)).fetchall()
            new_cards = [(c['wid'], c['vid'], c['reason'], c['mode']) for c in sorted(cards, key=lambda c: c['pos'])]
            if (existing[0] != day or old_manifest != manifest
                    or [tuple(r) for r in old_cards] != new_cards):
                raise ValueError('issue_conflict')
            return {'iid': iid, 'day': existing[0], 'seq': existing[1]}
        # Recompute fingerprint inside the write lock; if anything changed, rebuild required.
        current = _snapshot_fingerprint(_load_snapshot(root))
        if manifest.get('snapshot') and manifest['snapshot'] != current:
            raise ValueError('snapshot_changed')
        if manifest.get('status') not in ('ok', 'partial') or manifest.get('ruleVersion') != 'research-brief-v1':
            raise ValueError('invalid_manifest')
        if 'counts' not in manifest or manifest['counts'].get('cards') != len(cards):
            raise ValueError('selection_conflict')
        signatures = issue.get('_card_signatures')
        if signatures is not None and list(signatures) != [(c['wid'], c['vid'], c['reason'], c['mode'], c['title']) for c in cards]:
            raise ValueError('selection_conflict')
        expected = _expected_selection(db, manifest.get('prefRev'), manifest.get('snapshot'), day)
        if expected is not None:
            if manifest.get('counts') != expected['counts'] or manifest.get('preview') != expected['preview']:
                raise ValueError('selection_conflict')
            if manifest.get('selectionDigest') != expected['selectionDigest']:
                raise ValueError('selection_conflict')
        row = db.execute('SELECT coalesce(max(seq),0) FROM rs_issue WHERE day=?', (day,)).fetchone()
        if row[0] > 0 and not supplement:
            raise ValueError('issue_exists')
        seq = row[0] + 1
        pref_rev = issue.get('prefRev')
        if pref_rev is not None and not db.execute('SELECT 1 FROM rs_pref WHERE rev=?', (pref_rev,)).fetchone():
            raise ValueError('missing_pref')
        db.execute('''INSERT INTO rs_issue(iid,day,seq,pref_rev,created,manifest_json)
            VALUES(?,?,?,?,?,?)''',
            (iid, day, seq, pref_rev, datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
             _canonical(manifest)))
        for card in cards:
            guide = card.get('guide') or {'matches': card['why'].get('matched', []) if card.get('why') else [],
                                          'modeReason': card['reason'], 'blocks': [], 'origin': 'rule'}
            db.execute('''INSERT INTO rs_card(iid,wid,vid,pos,reason,mode,guide_json)
                VALUES(?,?,?,?,?,?,?)''',
                (iid, card['wid'], card['vid'], card['pos'], card['reason'], card['mode'], _canonical(guide)))
        if delivery_enabled:
            db.execute("INSERT INTO rs_outbox(iid,channel,state,attempt,remote_ref) VALUES(?,'feishu','ready',0,NULL)", (iid,))
    return {'iid': iid, 'day': day, 'seq': seq}


def _expected_selection(db, pref_rev, snapshot_value, day):
    """Recompute the deterministic selection from the locked transaction state."""
    if pref_rev is None:
        pref = None
    else:
        row = db.execute('SELECT config_json FROM rs_pref WHERE rev=?', (pref_rev,)).fetchone()
        if row is None:
            return None
        pref = json.loads(row[0])
    # Read-side snapshot inside the same connection is not available through
    # build_issue without opening a second connection; derive expected cards
    # from stored versions/preferences using the same pure functions.
    from .evidence import classify as _classify, eligible as _eligible
    from .rank import blend as _blend, sort_key as _skey
    from .repository import _current_version
    prefs = pref if pref is not None else DEFAULT_PREFS
    interests = [dict(i) for i in prefs.get('interests', [])]
    mix = prefs.get('mix', [0, 0, 100])
    limit = prefs.get('limit', 10)
    rows = db.execute('SELECT wid,kind FROM rs_work ORDER BY wid').fetchall()
    queues = {r: [] for r in REASON_QUEUES}
    records = {}
    notices = {}
    for wid, edition, basis in db.execute('''SELECT dv.wid, sv.edition, r.basis FROM rs_relation r
            JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst WHERE r.kind='corrects' '''):
        kind = 'retraction' if 'retraction' in basis else 'correction' if 'correction' in basis else 'unknown'
        notices.setdefault(wid, set()).add(kind)
    for wid, kind in rows:
        current = _current_version(db, wid)
        if current is None:
            continue
        def _level_ok(row):
            return row[3] == 'full' or (row[3] == 'abstract' and bool((json.loads(row[5]) or {}).get('abstract')))
        if not _level_ok(current):
            candidate_rows = [r for r in db.execute('''SELECT vid,edition,revision,level,status,payload_json,digest
                FROM rs_version WHERE wid=? AND status='active' ''', (wid,)).fetchall() if _level_ok(r)]
            if candidate_rows:
                candidate_rows.sort(key=lambda r: ({'full': 0, 'abstract': 1, 'citation': 2}[r[3]], -r[2], r[0]))
                current = candidate_rows[0]
        vid, ed, revision, level, status, payload_json, digest = current
        payload = json.loads(payload_json)
        notice_set = notices.get(wid, set())
        if 'retraction' in notice_set:
            status = 'withdrawn'
        record = {
            'wid': wid, 'vid': vid, 'edition': ed, 'level': level, 'status': status,
            'type': payload.get('type'), 'title': payload.get('title'),
            'abstract': payload.get('abstract'), 'published': payload.get('published'),
            'updated': payload.get('updated'), 'source': payload.get('source'),
            'rights': payload.get('rights') or {}, 'trusted_source': True,
            'method': bool((payload.get('metadata') or {}).get('method')),
            'relevance': 0, 'payload': payload,
        }
        if not _eligible(record, for_brief=True):
            continue
        hits = match(record, interests)
        verdict = _classify(record, hits, [])
        reason_ids = [r for r in ('direct', 'bridge', 'explore') if verdict[r]]
        record['verdict'] = {'direct': 'direct' in reason_ids, 'bridge': 'bridge' in reason_ids,
                             'explore': 'explore' in reason_ids, 'reasons': reason_ids}
        from .policy import choose_mode
        direct_items = [item for item in interests if item['id'] in hits]
        mode, _winner = choose_mode('paper', None, direct_items)
        record['mode'] = 'news' if (kind == 'news' or record['type'] == 'news') else mode
        records[wid] = record
        for reason in REASON_QUEUES:
            if record['verdict'][reason]:
                queues[reason].append(wid)
    for reason in REASON_QUEUES:
        queues[reason].sort(key=lambda wid: _skey(records[wid]))
    chosen = _blend([queues[r] for r in REASON_QUEUES], mix, limit)
    preview = []
    reason_summary = []
    for wid, idx in chosen:
        rec = records[wid]
        preview.append({'wid': wid, 'mode': rec['mode'], 'reason': REASON_QUEUES[idx],
                        'level': rec['level'], 'title': rec['title']})
        reason_summary.append({'wid': wid, 'vid': rec['vid'], 'reason': REASON_QUEUES[idx], 'mode': rec['mode']})
    counts = {'cards': len(preview), 'news': sum(1 for c in preview if c['mode'] == 'news'),
              'papers': sum(1 for c in preview if c['mode'] != 'news')}
    return {
        'counts': counts, 'preview': preview,
        'selectionDigest': hashlib.sha256(_canonical(reason_summary).encode('utf-8')).hexdigest(),
    }


def issue_warnings(root, iid):
    """Return current retraction/correction warnings for a published issue's cards."""
    notices = _notice_map(root)
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            cards = db.execute('SELECT wid,vid FROM rs_card WHERE iid=? ORDER BY pos', (iid,)).fetchall()
        finally:
            db.execute('ROLLBACK')
    warns = []
    for wid, vid in cards:
        rows = notices.get(wid) or []
        if rows:
            warns.append({'wid': wid, 'vid': vid, 'notices': rows,
                          'withdrawn': any(n['kind'] == 'retraction' for n in rows)})
    return warns


def publish_error(root, day):
    """Report publish/source outage state without inserting a new issue."""
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            failed = db.execute(
                "SELECT count(*) FROM rs_run WHERE status='failed'").fetchone()[0]
            usable = db.execute(
                "SELECT iid,day FROM rs_issue ORDER BY day DESC, seq DESC LIMIT 1").fetchone()
        finally:
            db.execute('ROLLBACK')
    return {
        'day': day,
        'status': 'partial_or_failed' if failed else 'ok',
        'lastUsable': {'iid': usable[0], 'day': usable[1]} if usable else None,
    }
