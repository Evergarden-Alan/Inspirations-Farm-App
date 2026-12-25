"""Evidence eligibility and guide-block validation (D1 / R02/R05)."""
from unicodedata import normalize

LEVELS = ('citation', 'abstract', 'full')
STATUSES = ('active', 'check', 'withdrawn')
BLOCK_KINDS = ('fact', 'explanation', 'limit', 'question')
ORIGINS = ('source', 'rule', 'model', 'fixture')


def eligible(record, *, for_brief=True):
    """Whether a frozen work version may enter selection.

    Citation-only records are library clues and never enter the brief.
    Withdrawn/check versions, untrusted sources and display-disallowed rights
    are always ineligible. Missing abstracts do not silently upgrade evidence.
    """
    if not isinstance(record, dict):
        return False
    wid = record.get('wid')
    if not isinstance(wid, str) or not wid:
        return False
    if record.get('status') != 'active':
        return False
    if not record.get('trusted_source'):
        return False
    rights = record.get('rights')
    if not isinstance(rights, dict) or rights.get('display') is not True:
        return False
    level = record.get('level')
    if level not in LEVELS:
        return False
    if for_brief and level == 'citation':
        return False
    return True


def _fold(value):
    return normalize('NFKC', value).casefold()


def match(record, interests):
    """Return direct-hit interest ids, deterministically sorted.

    Terms are literal plain text matched against the title and abstract after
    NFKC/casefold folding. No regex, stems or inferred synonyms.
    """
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
    """Validate guide blocks; refs must point at allowed version ids.

    Guide text is plain source-backed text. Caller passes the versions that
    may be cited (same work and same frozen version); no HTML is rendered.
    """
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
        cleaned.append({'kind': block['kind'], 'text': text, 'refs': clean_refs})
    return cleaned


def classify(record, direct_hits, bridge_bases):
    """Reason flags and traceable reason list for one frozen record.

    Bridge promotion needs both a non-empty traceable basis and method/result
    evidence actually present in the record; otherwise it cannot be queued as
    a bridge. Everything eligible remains available as explore unless invalid.
    """
    if not eligible(record, for_brief=False):
        return {'direct': False, 'bridge': False, 'explore': False, 'reasons': []}
    if not eligible(record, for_brief=True):
        # citation-only clue: no discovery promotion, explore only outside brief
        return {'direct': False, 'bridge': False, 'explore': False, 'reasons': []}
    bases = [b for b in (bridge_bases or ()) if isinstance(b, str) and b.strip()]
    bridge = bool(bases) and bool(record.get('method')) and record.get('status') == 'active'
    direct = bool(direct_hits)
    # Every eligible item remains available as an explore candidate, but the
    # reason list explains only positive promotions above the baseline.
    reasons = []
    if direct:
        reasons.append('direct')
    if bridge:
        reasons.append('bridge')
    return {'direct': direct, 'bridge': bridge, 'explore': True, 'reasons': reasons}
