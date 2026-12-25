"""Normalized per-source batch preparation (C2, pure function, no I/O)."""
from datetime import datetime, timezone
import hashlib
import json
import re

EDITION = re.compile(r'^(arxiv|doi|pmid|news):\S+$')
_NS = re.compile(r'^[a-z0-9-]{1,40}$')


def _now_iso(clock):
    value = clock()
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise ValueError('invalid_clock')
    return value.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _normalize_candidate(raw):
    if hasattr(raw, 'edition'):
        source, keys, edition, payload, relations, level = (
            raw.source, raw.keys, raw.edition, raw.payload, raw.relations, raw.level)
        from .types import payload_json
        payload = payload_json(raw)
    elif isinstance(raw, dict):
        source = raw.get('source')
        keys = raw.get('keys')
        edition = raw.get('edition')
        payload = raw.get('payload')
        relations = raw.get('relations', ())
        level = raw.get('level', 'citation')
    else:
        raise ValueError('invalid_candidate')
    if not isinstance(source, str) or not _NS.fullmatch(source):
        raise ValueError('invalid_candidate')
    if not isinstance(edition, str) or not EDITION.fullmatch(edition):
        raise ValueError('invalid_candidate')
    if not isinstance(keys, (list, tuple)) or not keys:
        raise ValueError('invalid_candidate')
    clean_keys = []
    for pair in keys:
        if not isinstance(pair, (list, tuple)) or len(pair) != 2:
            raise ValueError('invalid_candidate')
        ns, value = pair
        if not isinstance(ns, str) or ns not in ('doi', 'arxiv', 'pmid', 'news', 'source'):
            raise ValueError('invalid_candidate')
        if not isinstance(value, str) or not value or len(value) > 512:
            raise ValueError('invalid_candidate')
        clean_keys.append([ns, value])
    if level not in ('citation', 'abstract', 'full'):
        raise ValueError('invalid_candidate')
    if not isinstance(payload, dict):
        raise ValueError('invalid_candidate')
    clean_relations = []
    for relation in relations or ():
        if not isinstance(relation, (list, tuple)) or len(relation) != 2:
            raise ValueError('invalid_candidate')
        kind, target = relation
        if not isinstance(kind, str) or kind not in ('preprintOf', 'reports', 'corrects', 'candidate'):
            raise ValueError('invalid_candidate')
        if not isinstance(target, (list, tuple)) or len(target) != 2:
            raise ValueError('invalid_candidate')
        clean_relations.append([kind, [str(target[0]), str(target[1])]])
    normalized_payload = json.loads(_canonical(payload))
    return {
        'source': source,
        'keys': clean_keys,
        'edition': edition,
        'payload': normalized_payload,
        'relations': clean_relations,
        'level': level,
    }


def _candidate_digest(candidate):
    return hashlib.sha256(_canonical(candidate).encode('utf-8')).hexdigest()


def prepare_run(source, scope, pages, window, rid, clock, *, truncated=False):
    """Build a normalized, deduplicated, idempotent batch from parsed pages."""
    if not isinstance(source, str) or not source:
        raise ValueError('invalid_source')
    if not isinstance(scope, str) or not scope:
        raise ValueError('invalid_scope')
    if not isinstance(rid, str) or not rid:
        raise ValueError('invalid_run')
    if not isinstance(window, dict) or set(window) != {'from', 'to'}:
        raise ValueError('invalid_window')
    if not isinstance(pages, (list, tuple)):
        raise ValueError('invalid_pages')
    started = _now_iso(clock)
    candidates = []
    by_edition = {}
    issues = []
    accepted = rejected = blocking = 0
    page_count = len(pages)
    failed_pages = 0
    total_reported = 0
    pending_pages = 0
    for page_index, page in enumerate(pages, 1):
        if not isinstance(page, dict):
            raise ValueError('invalid_page')
        if page.get('failed'):
            failed_pages += 1
            blocking += 1
        if page.get('next_hint') not in (None, ''):
            pending_pages += 1
        for position, raw in enumerate(page.get('candidates') or [], 1):
            total_reported += 1
            try:
                candidate = _normalize_candidate(raw)
            except (ValueError, TypeError):
                rejected += 1
                blocking += 1
                issues.append([page_index, 'invalid_candidate'])
                continue
            if candidate['source'] != source:
                rejected += 1
                blocking += 1
                issues.append([page_index, 'source_mismatch'])
                continue
            digest = _candidate_digest(candidate)
            seen = by_edition.get(candidate['edition'])
            if seen is not None:
                rejected += 1
                if seen == digest:
                    issues.append([page_index, 'duplicate'])
                else:
                    blocking += 1
                    issues.append([page_index, 'edition_conflict'])
                continue
            by_edition[candidate['edition']] = digest
            candidates.append({'candidate': candidate, 'digest': digest})
            accepted += 1
        for issue in page.get('issues') or []:
            rejected += 1
            blocking += 1
            issues.append([page_index, 'source_issue'])
    last_hint = bool(page_count) and pages[-1].get('next_hint') not in (None, '')
    incomplete = bool(truncated) or last_hint
    if page_count == 0 or failed_pages == page_count:
        status = 'failed'
    elif accepted == 0 and (blocking or incomplete):
        status = 'failed'
    elif blocking or incomplete:
        status = 'partial'
    else:
        status = 'ok'
    capped_issues = issues[:100]
    report = {
        'pages': page_count, 'accepted': accepted, 'rejected': rejected,
        'issues': capped_issues, 'issueCount': len(issues), 'truncated': bool(truncated) or last_hint,
    }
    digest_source = {
        'format': 'research-run-v1', 'source': source, 'scope': scope,
        'window': window, 'rid': rid, 'status': status,
        'items': [entry['digest'] for entry in candidates],
        'issues': issues, 'truncated': bool(truncated) or last_hint,
    }
    digest = hashlib.sha256(_canonical(digest_source).encode('utf-8')).hexdigest()
    watermark = window['to'] if status == 'ok' else None
    internal = {}
    for entry in candidates:
        candidate = entry['candidate']
        payload = candidate.get('payload') or {}
        meta = payload.get('metadata') or {}
        if isinstance(meta, dict) and meta:
            internal[candidate['edition']] = meta
    return {
        'rid': rid, 'source': source, 'scope': scope, 'window': dict(window),
        'started': started, 'ended': _now_iso(clock), 'status': status,
        'watermark': watermark, 'digest': digest, 'report': report,
        'issues': issues,
        'internal': internal,
        'candidates': [entry['candidate'] for entry in candidates],
        'candidateDigests': {entry['candidate']['edition']: entry['digest'] for entry in candidates},
    }
