"""Reading-track preferences and deterministic mode selection (B1)."""
import re
import unicodedata

DEFAULT_CONFIG = {'interests': [], 'mix': [0, 0, 100], 'limit': 10}
_UUID = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def _fail(code='invalid_config'):
    raise ValueError(code)


def _text(value, low, high, code):
    if not isinstance(value, str) or not (low <= len(value) <= high) or not value.strip():
        _fail(code)
    if any(unicodedata.category(ch)[0] == 'C' for ch in value):
        _fail(code)
    return value


def _fold(value):
    return unicodedata.normalize('NFKC', value).strip().casefold()


def validate_preferences(config):
    if not isinstance(config, dict) or set(config) != {'interests', 'mix', 'limit'}:
        _fail()
    interests = config['interests']
    if not isinstance(interests, list) or len(interests) > 64:
        _fail()
    labels = set()
    ids = set()
    normalized = []
    for item in interests:
        if not isinstance(item, dict) or set(item) != {'id', 'label', 'terms', 'priority', 'mode', 'paused'}:
            _fail()
        ident = item['id']
        if not isinstance(ident, str) or not _UUID.fullmatch(ident):
            _fail()
        if ident.lower() in ids:
            _fail()
        ids.add(ident.lower())
        label = _text(item['label'], 1, 80, 'invalid_label')
        folded = _fold(label)
        if not folded or folded in labels:
            _fail()
        labels.add(folded)
        terms = item['terms']
        if not isinstance(terms, list) or not 1 <= len(terms) <= 12:
            _fail()
        clean_terms = []
        for term in terms:
            clean_terms.append(_text(term, 1, 80, 'invalid_term'))
        priority = item['priority']
        if type(priority) is not int or priority not in (1, 2, 3):
            _fail()
        mode = item['mode']
        if mode not in ('deep', 'light'):
            _fail()
        paused = item['paused']
        if type(paused) is not bool:
            _fail()
        normalized.append({
            'id': ident, 'label': label, 'terms': clean_terms,
            'priority': priority, 'mode': mode, 'paused': paused,
        })
    mix = config['mix']
    if not isinstance(mix, list) or len(mix) != 3:
        _fail()
    if any(type(part) is not int or part < 0 or part > 100 for part in mix):
        _fail()
    if sum(mix) != 100:
        _fail()
    limit = config['limit']
    if type(limit) is not int or not 1 <= limit <= 30:
        _fail()
    return {'interests': normalized, 'mix': list(mix), 'limit': limit}


def choose_mode(kind, override, direct):
    if kind == 'news':
        return ('news', None)
    if override is not None:
        if override not in ('deep', 'light'):
            raise ValueError('invalid_override')
        return (override, None)
    ranked = sorted(
        (p for p in direct if not p['paused']),
        key=lambda p: (-p['priority'], p['mode'] != 'deep', p['id']),
    )
    if not ranked:
        return ('light', None)
    return (ranked[0]['mode'], ranked[0]['id'])
