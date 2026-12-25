"""Frozen brief building and publication (D2, no model, deterministic)."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import hashlib
import json

from farm_core.store import connect
from farm_core.unit_of_work import write
from .evidence import classify, eligible, match, validate_blocks, ORIGINS
from .policy import DEFAULT_CONFIG, choose_mode
from .projection import TRUSTED_SOURCES
from .rank import blend, sort_key
from .repository import _current_version, _edition_rank, verified_notifications

TZ = timezone(timedelta(hours=8))
REASON_QUEUES = ('direct', 'bridge', 'explore')
DEFAULT_PREFS = {'interests': [], 'mix': [0, 0, 100], 'limit': 10}
GUIDE_KEYS = {'matches', 'modeReason', 'blocks', 'origin'}


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _day_of(now):
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise ValueError('invalid_clock')
    return now.astimezone(TZ).date().isoformat()


def _parse_utc(value):
    try:
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _day_runs(db, day):
    runs = []
    for rid, source, status, digest, ended in db.execute(
            'SELECT rid,source,status,digest,ended FROM rs_run ORDER BY rid').fetchall():
        stamp = _parse_utc(ended)
        if stamp is None:
            continue
        if stamp.astimezone(TZ).date().isoformat() == day:
            runs.append({'rid': rid, 'source': source, 'status': status, 'digest': digest, 'ended': ended})
    return runs


def _load_prefs(db, pref_rev=None):
    if pref_rev is None:
        row = db.execute('SELECT rev,config_json FROM rs_pref ORDER BY rev DESC LIMIT 1').fetchone()
    else:
        row = db.execute('SELECT rev,config_json FROM rs_pref WHERE rev=?', (pref_rev,)).fetchone()
    if row:
        return row[0], json.loads(row[1])
    return None, DEFAULT_PREFS


def _load_internal(db):
    out = {}
    for (report_json,) in db.execute('SELECT report_json FROM rs_run ORDER BY ended,rid'):
        try:
            report = json.loads(report_json)
        except (TypeError, ValueError):
            continue
        internal = report.get('internal') if isinstance(report, dict) else None
        if isinstance(internal, dict):
            for edition, meta in internal.items():
                if isinstance(meta, dict):
                    out.setdefault(edition, {}).update(meta)
    return out


def _notice_rows(db):
    rows = db.execute('''SELECT dv.wid, sv.edition, r.basis FROM rs_relation r
        JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst
        WHERE r.kind='corrects' ORDER BY dv.wid, r.basis, sv.edition''').fetchall()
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


def _fold_map(db):
    """Verified reports edges: news work -> target work, only when target exists."""
    out = {}
    rows = db.execute('''SELECT sv.wid, dv.wid FROM rs_relation r
        JOIN rs_version sv ON sv.vid=r.src JOIN rs_version dv ON dv.vid=r.dst
        WHERE r.kind='reports' ORDER BY sv.wid, dv.wid''').fetchall()
    for news_wid, target_wid in rows:
        if news_wid != target_wid:
            out.setdefault(news_wid, target_wid)
    return out


def _library_modes(db):
    return {wid: mode for wid, mode in db.execute(
        'SELECT wid,mode FROM rs_library WHERE mode IS NOT NULL ORDER BY wid')}


def _level_ok(row):
    """Return whether a version row (vid,wid,edition,revision,level,status,payload_json,digest) can be displayed."""
    _vid, _wid, _edition, _revision, level, _status, payload_json, _digest = row
    if level == 'full':
        return True
    payload = json.loads(payload_json) or {}
    if level == 'abstract':
        abstract = payload.get('abstract')
        return isinstance(abstract, str) and bool(abstract.strip())
    if level == 'citation':
        return payload.get('type') == 'news'
    return False


def _version_rank(row):
    vid, _wid, edition, revision, level, status, _payload_json, _digest = row
    status_rank = {'active': 0, 'check': 1, 'withdrawn': 2}.get(status, 3)
    base, version = _edition_rank(edition)
    level_rank = {'full': 0, 'abstract': 1, 'citation': 2}.get(level, 3)
    return (status_rank, level_rank, -base, -version, -revision, vid)


def _why(record, direct_hits, interests, winner, mode, level):
    labels = []
    for item in sorted(interests, key=lambda i: i['id']):
        if item['id'] in direct_hits:
            labels.append({'id': item['id'], 'label': item['label'],
                           'priority': item['priority'], 'paused': item['paused']})
    return {
        'source': record.get('source'), 'type': record.get('type'),
        'matched': labels, 'winner': winner, 'mode': mode,
        'published': record.get('published'), 'updated': record.get('updated'),
        'url': record.get('url'), 'level': level,
    }


def _default_guide(card):
    return {
        'matches': [dict(m) for m in (card.get('matched') or [])],
        'modeReason': card.get('reason'),
        'blocks': [],
        'origin': 'rule',
    }


def _select(db, day, prefs):
    """The single deterministic selection used by both build and publish checks."""
    if not isinstance(prefs, dict):
        prefs = DEFAULT_PREFS
    interests = [dict(i) for i in prefs.get('interests', [])]
    mix = prefs.get('mix', [0, 0, 100])
    limit = prefs.get('limit', 10)
    runs = _day_runs(db, day)
    run_ids = [run['rid'] for run in runs]
    if not runs:
        status = 'failed'
    elif all(run['status'] == 'failed' for run in runs):
        status = 'failed'
    elif any(run['status'] != 'ok' for run in runs):
        status = 'partial'
    else:
        status = 'ok'
    published_vids = {row[0] for row in db.execute('SELECT vid FROM rs_card')}
    candidates = {}
    if run_ids:
        marks = ','.join('?' for _ in run_ids)
        rows = db.execute(
            f'SELECT v.vid,v.wid,v.edition,v.revision,v.level,v.status,v.payload_json,v.digest '
            f'FROM rs_version v JOIN rs_seen s ON s.vid=v.vid WHERE s.rid IN ({marks}) '
            f'ORDER BY v.wid, v.vid', run_ids).fetchall()
        for row in rows:
            vid, wid = row[0], row[1]
            if vid in published_vids:
                continue
            if not _level_ok(row):
                continue
            group = candidates.setdefault(wid, {})
            if vid not in group or _version_rank(row) < _version_rank(group[vid]):
                group[vid] = row
    notices = _notice_rows(db)
    folds = _fold_map(db)
    library = _library_modes(db)
    internal = _load_internal(db)
    queues = {reason: [] for reason in REASON_QUEUES}
    records = {}
    warnings = []
    auxiliary = {}
    seen_warning = set()
    for wid in sorted(candidates):
        group = candidates[wid]
        chosen = min(group.values(), key=_version_rank)
        vid, _wid, edition, revision, level, status_row, payload_json, digest = chosen
        payload = json.loads(payload_json) or {}
        work_notices = notices.get(wid, [])
        if work_notices and wid not in seen_warning:
            warnings.append({'wid': wid, 'notices': work_notices})
            seen_warning.add(wid)
        status_value = status_row
        if any(n['kind'] == 'retraction' for n in work_notices):
            status_value = 'withdrawn'
        meta = internal.get(edition) or {}
        bridge_bases = meta.get('bridgeBasis') if isinstance(meta.get('bridgeBasis'), (list, tuple)) else []
        bridge_bases = [b for b in bridge_bases if isinstance(b, str) and b.strip()]
        record = {
            'wid': wid, 'vid': vid, 'edition': edition, 'revision': revision,
            'level': level, 'status': status_value, 'type': payload.get('type'),
            'title': payload.get('title'), 'abstract': payload.get('abstract'),
            'published': payload.get('published'), 'updated': payload.get('updated'),
            'url': payload.get('url'), 'source': payload.get('source'),
            'authors': payload.get('authors') or [],
            'rights': payload.get('rights') or {},
            'locations': payload.get('locations') or [],
            'language': payload.get('language'),
            'trusted_source': payload.get('source') in TRUSTED_SOURCES,
            'method': bool(meta.get('method')),
            'relevance': 0, 'payload': payload,
        }
        if not eligible(record, for_brief=True):
            continue
        if wid in folds and folds[wid] != wid:
            target = folds[wid]
            auxiliary.setdefault(target, []).append({
                'wid': wid, 'vid': vid, 'title': payload.get('title'),
                'source': payload.get('source'), 'url': payload.get('url'),
                'published': payload.get('published'),
            })
            continue
        hits = match(record, interests)
        verdict = classify(record, hits, bridge_bases)
        if verdict['explore']:
            reason_ids = ['explore']
        else:
            reason_ids = list(verdict['reasons'])
        record['match'] = {
            'direct': verdict['direct'], 'bridge': verdict['bridge'],
            'explore': verdict['explore'], 'interestIds': hits,
            'reasonIds': reason_ids,
        }
        direct_items = [item for item in interests if item['id'] in hits]
        override = library.get(wid)
        kind = 'news' if (record.get('type') == 'news' or record.get('source') == 'mit-news') else 'paper'
        mode, winner = choose_mode(kind, override, direct_items)
        record['reason_hits'] = hits
        record['verdict'] = {
            'direct': 'direct' in reason_ids, 'bridge': 'bridge' in reason_ids,
            'explore': 'explore' in reason_ids, 'reasons': reason_ids,
        }
        record['mode'] = mode
        record['winner'] = winner
        record['why'] = _why(record, hits, interests, winner, mode, level)
        records[wid] = record
        for reason in REASON_QUEUES:
            if record['verdict'][reason]:
                queues[reason].append(wid)
    for reason in REASON_QUEUES:
        queues[reason].sort(key=lambda wid: sort_key(records[wid]))
    # A blended selection never relabels an item into another reason queue: a
    # direct/bridge item is only eligible for its own reasons, so explore must
    # not backfill it.  When explore is queued alongside direct/bridge, keep
    # explore to items without direct/bridge reasons.
    has_other = {wid for r in ('direct', 'bridge') for wid in queues[r]}
    effective_queues = [queues['direct'], queues['bridge'],
                        [wid for wid in queues['explore'] if wid not in has_other]]
    chosen = blend(effective_queues, mix, limit)
    cards = []
    for pos, (wid, queue_index) in enumerate(chosen):
        rec = records[wid]
        reason = REASON_QUEUES[queue_index]
        card = {
            'wid': wid, 'vid': rec['vid'], 'pos': pos, 'reason': reason,
            'mode': rec['mode'], 'title': rec['title'], 'source': rec['source'],
            'level': rec['level'], 'status': rec['status'], 'edition': rec['edition'],
            'why': rec['why'], 'match': rec['match'], 'matched': rec['why']['matched'],
            'auxiliary': sorted(auxiliary.get(wid, []), key=lambda a: a['wid']),
        }
        card['guide'] = _default_guide(card)
        cards.append(card)
    counts = {
        'cards': len(cards),
        'news': sum(1 for c in cards if c['mode'] == 'news'),
        'papers': sum(1 for c in cards if c['mode'] != 'news'),
    }
    preview = [{'wid': c['wid'], 'mode': c['mode'], 'reason': c['reason'],
                'level': c['level'], 'title': c['title']} for c in cards]
    digest = hashlib.sha256(_canonical([
        {'wid': c['wid'], 'vid': c['vid'], 'reason': c['reason'], 'mode': c['mode']}
        for c in cards]).encode('utf-8')).hexdigest()
    sources = [{'rid': r['rid'], 'source': r['source'], 'status': r['status']} for r in runs]
    return {
        'day': day, 'runs': runs, 'runIds': run_ids, 'status': status,
        'sources': sources, 'cards': cards, 'counts': counts, 'preview': preview,
        'selectionDigest': digest, 'warnings': warnings,
    }


def _fingerprint(db, day, pref_rev, prefs):
    source = {
        'day': day, 'pref_rev': pref_rev, 'prefs': prefs,
        'runs': [[r['rid'], r['source'], r['status'], r['digest'], r['ended']] for r in _day_runs(db, day)],
        'versions': [list(row) for row in db.execute(
            'SELECT vid,wid,edition,revision,level,status,digest FROM rs_version ORDER BY vid')],
        'published': [list(row) for row in db.execute(
            'SELECT iid,wid,vid FROM rs_card ORDER BY iid,pos')],
        'library': [list(row) for row in db.execute(
            'SELECT wid,rev,saved,later,mode FROM rs_library ORDER BY wid')],
        'relations': [list(row) for row in db.execute(
            'SELECT src,dst,kind,basis FROM rs_relation ORDER BY src,dst,kind')],
        'receipt_seq': db.execute('SELECT coalesce(max(seq),0) FROM rs_receipt').fetchone()[0],
    }
    return hashlib.sha256(_canonical(source).encode('utf-8')).hexdigest()


def build_issue(root, now, iid):
    """Build a frozen brief outside the write lock; no model calls."""
    if not isinstance(iid, str) or not iid:
        raise ValueError('invalid_issue')
    day = _day_of(now)
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            pref_rev, prefs = _load_prefs(db)
            selected = _select(db, day, prefs)
            snapshot = _fingerprint(db, day, pref_rev, prefs)
        finally:
            db.execute('ROLLBACK')
    manifest = {
        'ruleVersion': 'research-brief-v1',
        'preview': selected['preview'],
        'runIds': selected['runIds'],
        'sources': selected['sources'],
        'status': selected['status'],
        'counts': selected['counts'],
        'selectionDigest': selected['selectionDigest'],
        'prefRev': pref_rev,
        'snapshot': snapshot,
        'warnings': selected['warnings'],
    }
    cards = selected['cards']
    return {
        'iid': iid, 'day': day, 'prefRev': pref_rev, 'cards': cards,
        'manifest': manifest, 'snapshot': snapshot,
        '_card_signatures': [(c['wid'], c['vid'], c['reason'], c['mode'], c['title']) for c in cards],
        'preview': [{'wid': c['wid'], 'mode': c['mode'], 'reason': c['reason'],
                     'level': c['level'], 'title': c['title'], 'source': c['source'],
                     'edition': c['edition'], 'matched': c['matched'], 'modeReason': c['why']['mode'],
                     'winner': c['why']['winner']} for c in cards],
        'warnings': selected['warnings'],
    }


def _validate_guide(guide, *, vid, reason):
    if not isinstance(guide, dict) or set(guide) != GUIDE_KEYS:
        raise ValueError('invalid_guide')
    origin = guide['origin']
    if origin not in ORIGINS:
        raise ValueError('invalid_origin')
    if not isinstance(guide['modeReason'], str) or not 1 <= len(guide['modeReason']) <= 32:
        raise ValueError('invalid_mode_reason')
    if not isinstance(guide['matches'], list) or len(guide['matches']) > 64:
        raise ValueError('invalid_matches')
    for item in guide['matches']:
        if not isinstance(item, dict):
            raise ValueError('invalid_matches')
    blocks = validate_blocks(guide['blocks'], origin=origin, allowed_vids={vid})
    return {'matches': [dict(m) for m in guide['matches']],
            'modeReason': guide['modeReason'], 'blocks': blocks, 'origin': origin}


def _validate_issue(issue):
    if not isinstance(issue, dict) or not isinstance(issue.get('iid'), str) or not issue['iid']:
        raise ValueError('invalid_issue')
    if not isinstance(issue.get('day'), str) or len(issue['day']) != 10:
        raise ValueError('invalid_issue')
    snapshot = issue.get('snapshot')
    if not isinstance(snapshot, str) or len(snapshot) != 64:
        raise ValueError('invalid_snapshot')
    cards = issue.get('cards')
    manifest = issue.get('manifest')
    if not isinstance(cards, list) or not isinstance(manifest, dict):
        raise ValueError('invalid_issue')
    required = {'ruleVersion', 'preview', 'runIds', 'sources', 'status', 'counts',
                'selectionDigest', 'prefRev', 'snapshot', 'warnings'}
    if not required.issubset(manifest):
        raise ValueError('invalid_manifest')
    if manifest.get('ruleVersion') != 'research-brief-v1':
        raise ValueError('invalid_manifest')
    if manifest.get('status') not in ('ok', 'partial'):
        raise ValueError('invalid_manifest')
    if manifest.get('snapshot') != snapshot:
        raise ValueError('invalid_snapshot')
    if (not isinstance(manifest.get('preview'), list) or not isinstance(manifest.get('runIds'), list)
            or not isinstance(manifest.get('sources'), list)):
        raise ValueError('invalid_manifest')
    if not isinstance(manifest.get('counts'), dict) or manifest['counts'].get('cards') != len(cards):
        raise ValueError('selection_conflict')
    if not isinstance(manifest.get('selectionDigest'), str) or len(manifest['selectionDigest']) != 64:
        raise ValueError('invalid_manifest')
    seen_wid = set()
    prepared = []
    for index, card in enumerate(cards):
        if not isinstance(card, dict) or card.get('reason') not in REASON_QUEUES:
            raise ValueError('invalid_card')
        if card.get('mode') not in ('deep', 'light', 'news'):
            raise ValueError('invalid_card')
        if not isinstance(card.get('wid'), str) or not card['wid'] or card['wid'] in seen_wid:
            raise ValueError('invalid_card')
        if not isinstance(card.get('vid'), str) or not card['vid']:
            raise ValueError('invalid_card')
        if card.get('pos') != index:
            raise ValueError('invalid_card')
        if not isinstance(card.get('why'), dict) or not isinstance(card.get('match'), dict):
            raise ValueError('invalid_card')
        seen_wid.add(card['wid'])
        guide = card['guide'] if 'guide' in card else _default_guide(card)
        prepared.append((card, _validate_guide(guide, vid=card['vid'], reason=card['reason'])))
    return prepared, manifest


def publish(root, issue, *, delivery_enabled=False, supplement=False):
    """Persist a frozen issue in one write transaction; verify snapshot inside lock."""
    prepared, manifest = _validate_issue(issue)
    iid = issue['iid']
    day = issue['day']
    with write(root) as db:
        existing = db.execute('SELECT day,seq,manifest_json FROM rs_issue WHERE iid=?', (iid,)).fetchone()
        if existing:
            old_manifest = json.loads(existing[2])
            old_cards = [tuple(row) for row in db.execute(
                'SELECT wid,vid,pos,reason,mode,guide_json FROM rs_card WHERE iid=? ORDER BY pos', (iid,)).fetchall()]
            new_cards = [(c['wid'], c['vid'], c['pos'], c['reason'], c['mode'], _canonical(g))
                         for c, g in prepared]
            if existing[0] != day or old_manifest != manifest or old_cards != new_cards:
                raise ValueError('issue_conflict')
            return {'iid': iid, 'day': existing[0], 'seq': existing[1]}
        latest_rev, latest_prefs = _load_prefs(db)
        current = _fingerprint(db, day, latest_rev, latest_prefs)
        if manifest['snapshot'] != current:
            raise ValueError('snapshot_changed')
        pref_rev = manifest.get('prefRev')
        if pref_rev is not None and not db.execute('SELECT 1 FROM rs_pref WHERE rev=?', (pref_rev,)).fetchone():
            raise ValueError('missing_pref')
        _rev, prefs = _load_prefs(db, pref_rev)
        expected = _select(db, day, prefs)
        if (manifest.get('counts') != expected['counts']
                or manifest.get('preview') != expected['preview']
                or manifest.get('selectionDigest') != expected['selectionDigest']
                or manifest.get('runIds') != expected['runIds']
                or manifest.get('sources') != expected['sources']
                or manifest.get('status') != expected['status']
                or manifest.get('warnings') != expected['warnings']):
            raise ValueError('selection_conflict')
        if len(prepared) != len(expected['cards']):
            raise ValueError('selection_conflict')
        for (card, guide), want in zip(prepared, expected['cards']):
            for field in ('wid', 'vid', 'pos', 'reason', 'mode', 'title', 'source', 'level', 'status', 'edition'):
                if card.get(field) != want.get(field):
                    raise ValueError('selection_conflict')
            if card.get('matched') != want.get('matched'):
                raise ValueError('selection_conflict')
            # No model path: the persisted guide must be exactly the normalized
            # rule guide recomputed from the locked selection (matches,
            # modeReason, blocks, origin), bound to this preference revision.
            expected_guide = _default_guide(want)
            if _canonical(guide) != _canonical(expected_guide):
                raise ValueError('selection_conflict')
            row = db.execute('SELECT wid FROM rs_version WHERE vid=?', (card['vid'],)).fetchone()
            if row is None or row[0] != card['wid']:
                raise ValueError('selection_conflict')
        row = db.execute('SELECT coalesce(max(seq),0) FROM rs_issue WHERE day=?', (day,)).fetchone()
        if row[0] > 0 and not supplement:
            raise ValueError('issue_exists')
        seq = row[0] + 1
        db.execute('''INSERT INTO rs_issue(iid,day,seq,pref_rev,created,manifest_json)
            VALUES(?,?,?,?,?,?)''',
            (iid, day, seq, pref_rev, datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
             _canonical(manifest)))
        for (card, guide) in prepared:
            db.execute('''INSERT INTO rs_card(iid,wid,vid,pos,reason,mode,guide_json)
                VALUES(?,?,?,?,?,?,?)''',
                (iid, card['wid'], card['vid'], card['pos'], card['reason'], card['mode'], _canonical(guide)))
        if delivery_enabled:
            db.execute("INSERT INTO rs_outbox(iid,channel,state,attempt,remote_ref) VALUES(?,'feishu','ready',0,NULL)", (iid,))
    return {'iid': iid, 'day': day, 'seq': seq}


def issue_warnings(root, iid):
    """Return current retraction/correction warnings for a published issue's cards."""
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            notices = _notice_rows(db)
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
    """Report publish/source outage state for one Shanghai day (legacy shape).

    Status covers only checks ending on that local day; lastUsable is the most
    recent issue on or before that day so future issues do not leak backwards.
    """
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            runs = _day_runs(db, day)
            usable = db.execute(
                "SELECT iid,day FROM rs_issue WHERE day <= ? ORDER BY day DESC, seq DESC LIMIT 1",
                (day,)).fetchone()
        finally:
            db.execute('ROLLBACK')
    if runs and all(run['status'] == 'ok' for run in runs):
        status = 'ok'
    else:
        status = 'partial_or_failed'
    return {
        'day': day,
        'status': status,
        'lastUsable': {'iid': usable[0], 'day': usable[1]} if usable else None,
    }
