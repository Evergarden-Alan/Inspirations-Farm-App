"""Evidence eligibility and guide-block validation (D1 / R02/R05, H3 rulings)."""
from unicodedata import normalize

LEVELS = ('citation', 'abstract', 'full')
STATUSES = ('active', 'check', 'withdrawn')
BLOCK_KINDS = ('fact', 'explanation', 'limit', 'question')
ORIGINS = ('source', 'rule', 'model', 'fixture')


def _has_abstract(record):
    abstract = record.get('abstract')
    return isinstance(abstract, str) and bool(abstract.strip())


def eligible(record, *, for_brief=True):
    """Whether a frozen work version may enter selection.

    Product ruling: an independent news item is a legitimate brief card; a
    citation-only paper is a library clue and never enters the brief or the
    close-reading selection; an abstract-level record must actually have an
    abstract. Trust/rights come from the controlled projection, never from
    foreign strings/ints.
    """
    if not isinstance(record, dict):
        return False
    wid = record.get('wid')
    if not isinstance(wid, str) or not wid:
        return False
    if record.get('status') != 'active':
        return False
    if record.get('trusted_source') is not True:
        return False
    rights = record.get('rights')
    if not isinstance(rights, dict) or rights.get('display') is not True:
        return False
    level = record.get('level')
    if level not in LEVELS:
        return False
    if level == 'abstract' and not _has_abstract(record):
        return False
    kind = record.get('type')
    if level == 'citation':
        if for_brief:
            return kind == 'news'
        return True
    return True


def _fold(value):
    return normalize('NFKC', value).casefold()


def match(record, interests):
    """Return direct-hit interest ids, deterministic; plain text, no regex."""
    haystack = _fold(str(record.get('title') or '') + '\n' + str(record.get('abstract') or ''))
    hits = []
    for item in sorted(interests, key=lambda p: p['id']):
        if item.get('paused'):
            continue
        for term in item.get('terms', ()):
            needle = _fold(term)
            if needle and needle in haystack:
                hits.append(item['id'])
                break
    return hits


def validate_blocks(blocks, *, origin, allowed_vids):
    """Validate guide blocks; facts require a located same-version citation."""
    if origin not in ORIGINS:
        raise ValueError('invalid_origin')
    if not isinstance(blocks, list):
        raise ValueError('invalid_blocks')
    cleaned = []
    for block in blocks:
        if not isinstance(block, dict) or set(block) != {'kind', 'text', 'refs'}:
            raise ValueError('invalid_block')
        if block['kind'] not in BLOCK_KINDS:
            raise ValueError('invalid_kind')
        text = block['text']
        if not isinstance(text, str) or not 1 <= len(text) <= 2000:
            raise ValueError('invalid_text')
        refs = block['refs']
        if not isinstance(refs, list):
            raise ValueError('invalid_refs')
        clean_refs = []
        for ref in refs:
            if not isinstance(ref, dict) or set(ref) != {'vid', 'locator'}:
                raise ValueError('invalid_ref')
            vid, locator = ref['vid'], ref['locator']
            if not isinstance(vid, str) or vid not in allowed_vids:
                raise ValueError('ref_not_allowed')
            if not isinstance(locator, str) or not 1 <= len(locator) <= 120:
                raise ValueError('invalid_locator')
            clean_refs.append({'vid': vid, 'locator': locator})
        if block['kind'] == 'fact' and not clean_refs:
            raise ValueError('fact_requires_ref')
        cleaned.append({'kind': block['kind'], 'text': text, 'refs': clean_refs})
    return cleaned


def classify(record, direct_hits, bridge_bases):
    """Reason flags for one frozen record.

    A direct or bridge hit owns the item; explore is the public baseline only
    for items without either reason (never a relabel to fill a quota).
    """
    if not eligible(record, for_brief=True):
        return {'direct': False, 'bridge': False, 'explore': False, 'reasons': []}
    bases = [b for b in (bridge_bases or ()) if isinstance(b, str) and b.strip()]
    bridge = bool(bases) and bool(record.get('method')) and record.get('status') == 'active'
    direct = bool(direct_hits)
    explore = not direct and not bridge
    reasons = []
    if direct:
        reasons.append('direct')
    if bridge:
        reasons.append('bridge')
    return {'direct': direct, 'bridge': bridge, 'explore': explore, 'reasons': reasons}
