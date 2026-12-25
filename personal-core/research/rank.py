"""Deterministic multi-queue selection (D1, pure functions)."""
from datetime import datetime, timezone
from .evidence import classify  # re-exported for callers


def _validate_mix(mix):
    if not isinstance(mix, (list, tuple)) or len(mix) != 3:
        raise ValueError('invalid_mix')
    if any(type(part) is not int or part < 0 or part > 100 for part in mix):
        raise ValueError('invalid_mix')
    if sum(mix) != 100:
        raise ValueError('invalid_mix')


def blend(queues, mix, limit):
    """Blend ordered queues by weighted apportionment with cross-queue dedup."""
    _validate_mix(mix)
    if type(limit) is not int or limit < 0:
        raise ValueError('invalid_limit')
    if not isinstance(queues, (list, tuple)) or len(queues) != 3:
        raise ValueError('invalid_queues')
    if any(not isinstance(q, (list, tuple)) for q in queues):
        raise ValueError('invalid_queues')
    pending = [list(q) for q in queues]
    chosen, counts, result = set(), [0, 0, 0], []
    while len(result) < limit:
        for q in pending:
            while q and q[0] in chosen:
                q.pop(0)
        valid = [i for i, q in enumerate(pending) if q and mix[i]]
        if not valid:
            break
        i = max(valid, key=lambda k: (mix[k] * (len(result) + 1) - 100 * counts[k], -k))
        wid = pending[i].pop(0)
        if wid in chosen:
            continue
        chosen.add(wid)
        counts[i] += 1
        result.append((wid, i))
    return result


def _timestamp(value):
    if type(value) is int:
        return value
    if isinstance(value, str) and value:
        text = value.strip()
        try:
            if len(text) == 4:
                return datetime(int(text), 1, 1, tzinfo=timezone.utc).timestamp()
            if len(text) == 7:
                year, month = text.split('-')
                return datetime(int(year), int(month), 1, tzinfo=timezone.utc).timestamp()
            if len(text) == 10:
                year, month, day = text.split('-')
                return datetime(int(year), int(month), int(day), tzinfo=timezone.utc).timestamp()
            parsed = datetime.fromisoformat(text.replace('Z', '+00:00'))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return parsed.timestamp()
        except (ValueError, TypeError):
            return 0
    return 0


def sort_key(record):
    """Within-queue ordering: method/result, relevance tier, updated desc, wid asc."""
    raw = record.get('updated')
    if raw in (None, ''):
        raw = record.get('published')
    return (
        0 if record.get('method') else 1,
        int(record.get('relevance', 0)),
        -int(_timestamp(raw)),
        str(record.get('wid', '')),
    )


def match(record, interests):
    from .evidence import match as _match
    return _match(record, interests)


def classify(record, direct_hits, bridge_bases):
    from .evidence import classify as _classify
    return _classify(record, direct_hits, bridge_bases)
