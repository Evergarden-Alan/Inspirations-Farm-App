"""Strict runtime validators for shared Python/TS research JSON contract."""
import re

UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
SHA_RE = re.compile(r'^[0-9a-f]{64}$')
STATUSES = ('ok', 'partial', 'failed')
LEVELS = ('citation', 'abstract', 'full')
ITEM_STATUSES = ('active', 'check', 'withdrawn')
MODES = ('deep', 'light', 'news')
REASONS = ('direct', 'bridge', 'explore')
TYPES = ('preprint', 'conference', 'journal', 'review', 'news', 'other')
BLOCK_KINDS = ('fact', 'explanation', 'limit', 'question')
ORIGINS = ('source', 'rule', 'model', 'fixture')
VIEWS = ('brief', 'active', 'later', 'saved', 'linked')
MAX_TEXT = 2000
MAX_LOCATOR = 120
MAX_URL = 2048


class ContractError(ValueError):
    pass


def _fail():
    raise ContractError('invalid_contract')


def _obj(value, keys):
    if not isinstance(value, dict) or set(value) != set(keys):
        _fail()
    return value


def _str(value, *, max_len=None, nonempty=True):
    if not isinstance(value, str):
        _fail()
    if nonempty and not value:
        _fail()
    if max_len is not None and len(value) > max_len:
        _fail()
    return value


def _uuid(value):
    if not isinstance(value, str) or not UUID_RE.match(value):
        _fail()
    return value


def _int(value, low=0, high=None):
    if type(value) is not int or value < low or (high is not None and value > high):
        _fail()
    return value


def _bool(value):
    if type(value) is not bool:
        _fail()
    return value


def _url(value):
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > MAX_URL or not value.startswith('https://'):
        _fail()
    return value


def _date(value):
    if value is None:
        return None
    if not isinstance(value, str) or not 4 <= len(value) <= 32:
        _fail()
    return value


def validate_guide(guide, *, allowed_vids=None):
    _obj(guide, ('matches', 'modeReason', 'blocks', 'origin'))
    if not isinstance(guide['matches'], list) or len(guide['matches']) > 64:
        _fail()
    for item in guide['matches']:
        _obj(item, ('id', 'label', 'priority', 'paused'))
        _uuid(item['id'])
        _str(item['label'], max_len=80)
        _int(item['priority'], 1, 3)
        _bool(item['paused'])
    _str(guide['modeReason'], max_len=32)
    if guide['origin'] not in ORIGINS:
        _fail()
    if not isinstance(guide['blocks'], list):
        _fail()
    for block in guide['blocks']:
        _obj(block, ('kind', 'text', 'refs'))
        if block['kind'] not in BLOCK_KINDS:
            _fail()
        _str(block['text'], max_len=MAX_TEXT)
        if not isinstance(block['refs'], list):
            _fail()
        if block['kind'] == 'fact' and not block['refs']:
            _fail()
        for ref in block['refs']:
            _obj(ref, ('vid', 'locator'))
            _uuid(ref['vid'])
            if allowed_vids is not None and ref['vid'] not in allowed_vids:
                _fail()
            _str(ref['locator'], max_len=MAX_LOCATOR, nonempty=False)
    return guide


def _item(item, *, allowed_vids=None):
    _obj(item, ('wid', 'vid', 'title', 'type', 'level', 'status', 'mode', 'reason', 'why',
                'saved', 'later', 'stage', 'finished', 'revision'))
    _uuid(item['wid'])
    _uuid(item['vid'])
    _str(item['title'], max_len=512, nonempty=False)
    if item['type'] not in TYPES:
        _fail()
    if item['level'] not in LEVELS or item['status'] not in ITEM_STATUSES:
        _fail()
    if item['mode'] not in MODES:
        _fail()
    if item['reason'] is not None and item['reason'] not in REASONS:
        _fail()
    if item['why'] is not None:
        validate_guide(item['why'], allowed_vids=allowed_vids)
    _bool(item['saved'])
    _bool(item['later'])
    _int(item['stage'], 0, 6)
    _bool(item['finished'])
    _int(item['revision'], 0)
    return item


def validate_page(data):
    _obj(data, ('snapshot', 'latest', 'lastUsable', 'issue', 'items', 'next'))
    if not isinstance(data['snapshot'], str) or not SHA_RE.match(data['snapshot']):
        _fail()
    if data['latest'] is not None:
        latest = _obj(data['latest'], ('day', 'status', 'sources'))
        _str(latest['day'], max_len=10)
        if latest['status'] not in STATUSES:
            _fail()
        if not isinstance(latest['sources'], list) or len(latest['sources']) > 32:
            _fail()
        for source in latest['sources']:
            _obj(source, ('source', 'status', 'accepted', 'rejected'))
            _str(source['source'], max_len=40)
            if source['status'] not in STATUSES:
                _fail()
            _int(source['accepted'])
            _int(source['rejected'])
    for key in ('lastUsable', 'issue'):
        if data[key] is not None:
            target = _obj(data[key], ('iid', 'day') if key == 'lastUsable' else ('iid', 'day', 'seq'))
            _uuid(target['iid'])
            _str(target['day'], max_len=10)
            if key == 'issue':
                _int(target['seq'], 1)
    if not isinstance(data['items'], list):
        _fail()
    for item in data['items']:
        _item(item)
    if data['next'] is not None:
        _str(data['next'], max_len=512)
    return data


def validate_detail(data):
    _obj(data, ('work', 'versions', 'current', 'card', 'library', 'reading', 'links'))
    work = _obj(data['work'], ('wid', 'kind'))
    _uuid(work['wid'])
    if work['kind'] not in ('paper', 'news'):
        _fail()
    if not isinstance(data['versions'], list) or len(data['versions']) > 500:
        _fail()
    allowed = set()
    for version in data['versions']:
        _obj(version, ('vid', 'edition', 'revision', 'level', 'status'))
        _uuid(version['vid'])
        allowed.add(version['vid'])
        _str(version['edition'], max_len=256)
        _int(version['revision'], 1)
        if version['level'] not in LEVELS or version['status'] not in ITEM_STATUSES:
            _fail()
    current = _obj(data['current'], ('vid', 'edition', 'revision', 'level', 'status', 'payload'))
    _uuid(current['vid'])
    if current['vid'] not in allowed:
        _fail()
    if current['level'] not in LEVELS or current['status'] not in ITEM_STATUSES:
        _fail()
    if current['payload'] is not None:
        payload = _obj(current['payload'], ('title', 'authors', 'source', 'url', 'published', 'updated',
                                            'type', 'review', 'abstract', 'rights', 'locations', 'language'))
        _str(payload['title'], max_len=512)
        if not isinstance(payload['authors'], list) or len(payload['authors']) > 20:
            _fail()
        for author in payload['authors']:
            _str(author, max_len=256)
        _str(payload['source'], max_len=40)
        _url(payload['url'])
        _date(payload['published'])
        _date(payload['updated'])
        if payload['type'] not in TYPES:
            _fail()
        if payload['review'] not in ('unknown', 'verified'):
            _fail()
        if payload['abstract'] is not None:
            _str(payload['abstract'], max_len=20000)
        rights = _obj(payload['rights'], ('display',))
        _bool(rights['display'])
        if not isinstance(payload['locations'], list):
            _fail()
        if payload['language'] is not None:
            _str(payload['language'], max_len=32)
    if data['card'] is not None:
        card = _obj(data['card'], ('iid', 'mode', 'reason', 'guide'))
        _uuid(card['iid'])
        if card['mode'] not in MODES or card['reason'] not in REASONS:
            _fail()
        validate_guide(card['guide'], allowed_vids=allowed)
    library = _obj(data['library'], ('revision', 'saved', 'later', 'mode'))
    _int(library['revision'], 0)
    _bool(library['saved'])
    _bool(library['later'])
    if library['mode'] not in ('deep', 'light', None):
        _fail()
    reading = _obj(data['reading'], ('vid', 'stage', 'lightDone', 'original', 'finished', 'notes'))
    _uuid(reading['vid'])
    if reading['vid'] not in allowed:
        _fail()
    _int(reading['stage'], 0, 6)
    _bool(reading['lightDone'])
    _bool(reading['original'])
    _bool(reading['finished'])
    if not isinstance(reading['notes'], list) or len(reading['notes']) != 6:
        _fail()
    for note in reading['notes']:
        _obj(note, ('text', 'locator'))
        _str(note['text'], max_len=MAX_TEXT, nonempty=False)
        _str(note['locator'], max_len=MAX_LOCATOR, nonempty=False)
    if not isinstance(data['links'], list) or len(data['links']) > 100:
        _fail()
    for link in data['links']:
        _obj(link, ('oid', 'kind', 'label', 'revision'))
        _uuid(link['oid'])
        if link['kind'] not in ('topic', 'question'):
            _fail()
        _str(link['label'], max_len=120)
        _int(link['revision'], 1)
    return data


def validate_preferences(data):
    _obj(data, ('revision', 'config'))
    _int(data['revision'], 0)
    config = _obj(data['config'], ('interests', 'mix', 'limit'))
    if not isinstance(config['interests'], list) or len(config['interests']) > 64:
        _fail()
    for item in config['interests']:
        _obj(item, ('id', 'label', 'terms', 'priority', 'mode', 'paused'))
        _uuid(item['id'])
        _str(item['label'], max_len=80)
        if not isinstance(item['terms'], list) or not 1 <= len(item['terms']) <= 12:
            _fail()
        for term in item['terms']:
            _str(term, max_len=80)
        _int(item['priority'], 1, 3)
        if item['mode'] not in ('deep', 'light'):
            _fail()
        _bool(item['paused'])
    mix = config['mix']
    if not isinstance(mix, list) or len(mix) != 3:
        _fail()
    for part in mix:
        _int(part, 0, 100)
    if sum(mix) != 100:
        _fail()
    _int(config['limit'], 1, 30)
    return data


def validate_objects(data):
    _obj(data, ('items', 'next'))
    if not isinstance(data['items'], list) or len(data['items']) > 30:
        _fail()
    for item in data['items']:
        _obj(item, ('oid', 'kind', 'label', 'revision'))
        _uuid(item['oid'])
        if item['kind'] not in ('topic', 'question'):
            _fail()
        _str(item['label'], max_len=120)
        _int(item['revision'], 1)
    if data['next'] is not None:
        _str(data['next'], max_len=512)
    return data


def validate_receipt(data):
    _obj(data, ('operationId', 'target', 'revision', 'action', 'appliedAt'))
    _uuid(data['operationId'])
    _str(data['target'], max_len=128)
    _int(data['revision'], 1)
    _str(data['action'], max_len=32)
    _str(data['appliedAt'], max_len=32)
    return data


def validate_command(data):
    from .commands import parse_command
    return parse_command(data)
