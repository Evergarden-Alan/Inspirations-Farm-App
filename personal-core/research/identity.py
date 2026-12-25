"""Identity normalization and work resolution (A1, pure functions)."""
import re
import unicodedata

_DOI_PREFIX = re.compile(r'^(?:doi:|https?://(?:dx\.)?doi\.org/)', re.IGNORECASE)
_DOI_SHAPE = re.compile(r'^10\.\d{4,9}/\S+$')
_DOI_BAD = re.compile(r'[\s\\]')
_DOI_AMBIGUOUS = re.compile(r'%')

_ARXIV_NEW = re.compile(r'^(\d{2})(\d{2})\.(\d{4,5})(?:v([1-9][0-9]*))?$')
_ARXIV_OLD = re.compile(r'^([a-z]+(?:-[a-z]+)*(?:\.[A-Z]{2})?)/(\d{7})(?:v([1-9][0-9]*))?$')
_ARXIV_PREFIX = re.compile(r'^(?:arxiv:|https?://arxiv\.org/(?:abs|pdf)/)', re.IGNORECASE)

_PMID_STRIP = re.compile(r'^pmid:\s*', re.IGNORECASE)
_NEWS_SOURCE = re.compile(r'^[a-z0-9][a-z0-9-]{0,39}$')
_NEWS_GUID = re.compile(r'^[A-Za-z0-9._:/-]{1,128}$')


def _ascii_lower(value):
    return ''.join(chr(ord(ch) + 32) if 'A' <= ch <= 'Z' else ch for ch in value)


def doi_key(raw):
    if not isinstance(raw, str):
        raise ValueError('invalid_doi')
    value = raw.strip()
    if not value or _DOI_BAD.search(value) or _DOI_AMBIGUOUS.search(value):
        raise ValueError('invalid_doi')
    if any(unicodedata.category(ch)[0] == 'C' for ch in value):
        raise ValueError('invalid_doi')
    prefix = _DOI_PREFIX.match(value)
    if prefix:
        value = value[prefix.end():]
    if _ascii_lower(value).startswith(('doi:', 'http://', 'https://')):
        raise ValueError('invalid_doi')
    value = _ascii_lower(value)
    if not _DOI_SHAPE.fullmatch(value) or value.endswith('/'):
        raise ValueError('invalid_doi')
    suffix = value.split('/', 1)[1]
    if not suffix.strip() or suffix.startswith('/'):
        raise ValueError('invalid_doi')
    return value


def arxiv_key(raw):
    if not isinstance(raw, str):
        raise ValueError('invalid_arxiv')
    value = raw.strip()
    if not value or any(ord(ch) < 32 for ch in value):
        raise ValueError('invalid_arxiv')
    stripped = _ARXIV_PREFIX.sub('', value)
    if stripped != value:
        if stripped.lower().startswith('arxiv:'):
            raise ValueError('invalid_arxiv')
        value = stripped
    elif value.lower().startswith('arxiv:'):
        value = value[len('arxiv:'):]
    new = _ARXIV_NEW.fullmatch(value)
    if new:
        year, month, number, version = new.groups()
        if not 1 <= int(year) <= 99 or not 1 <= int(month) <= 12:
            raise ValueError('invalid_arxiv')
        base = f'{year}{month}.{number}'
        return base, int(version) if version is not None else None
    old = _ARXIV_OLD.fullmatch(value)
    if old:
        archive, number, version = old.groups()
        base = f'{archive}/{number}'
        return base, int(version) if version is not None else None
    raise ValueError('invalid_arxiv')


def pmid_key(raw):
    if not isinstance(raw, str):
        raise ValueError('invalid_pmid')
    value = _PMID_STRIP.sub('', raw.strip())
    if not value or not value.isdigit() or len(value) > 12:
        raise ValueError('invalid_pmid')
    number = int(value)
    if number <= 0:
        raise ValueError('invalid_pmid')
    return str(number)


def notification_kind(notice):
    if not isinstance(notice, dict) or notice.get('verified') is not True:
        return 'unknown'
    kind = notice.get('kind')
    return kind if kind in ('correction', 'retraction') else 'unknown'


def news_key(source, guid):
    if not isinstance(source, str) or not _NEWS_SOURCE.fullmatch(source):
        raise ValueError('invalid_news_source')
    if not isinstance(guid, str):
        raise ValueError('invalid_news_guid')
    clean = unicodedata.normalize('NFC', guid.strip())
    if not clean or not _NEWS_GUID.fullmatch(clean) or any(ord(ch) < 32 for ch in clean):
        raise ValueError('invalid_news_guid')
    return ('news', f'{source}:{clean}')


def _target_keys(relation):
    if len(relation) == 2:
        kind, target = relation
        return kind, target
    raise ValueError('invalid_relation')


def _edge_target(candidate, key_to_work, verified_edges, kinds):
    own_keys = [tuple(k) for k in candidate.keys]
    targets = []
    for relation in candidate.relations:
        kind, target = _target_keys(relation)
        if kind not in kinds:
            continue
        target = tuple(target)
        if not any((own_key, target, kind) in verified_edges for own_key in own_keys):
            continue
        wid = key_to_work.get(target)
        if wid is not None:
            targets.append(wid)
    if not targets:
        return None
    return sorted(targets)[0]


def reports_target(candidate, key_to_work, verified_edges):
    """Display-only fold target for a verified news reports edge."""
    return _edge_target(candidate, key_to_work, verified_edges, ('reports',))


def notification_target(candidate, key_to_work, verified_edges):
    """Target work for a verified correction/retraction notice."""
    return _edge_target(candidate, key_to_work, verified_edges, ('corrects',))


def resolve(candidate, key_to_work, verified_edges):
    """Resolve one candidate to new|attach|review|reject and an existing wid.

    key_to_work maps trusted (namespace, value) pairs to work ids. verified_edges
    contains directed (source_key, target_key, kind) tuples. Work ids are never
    created here; persistence owns creation.
    """
    if not candidate.keys:
        return 'reject', None
    hits = []
    for key in candidate.keys:
        wid = key_to_work.get(tuple(key))
        if wid is not None:
            hits.append(wid)
    unique = sorted(set(hits))
    if len(unique) > 1:
        return 'reject', None
    own = unique[0] if unique else None
    own_keys = [tuple(k) for k in candidate.keys]
    targets = []
    for relation in candidate.relations:
        kind, target = _target_keys(relation)
        target = tuple(target)
        # Only a verified preprint-of relationship may share identity with an
        # existing work. Corrects/reports/candidate are evidence links, not
        # identity: a retraction notice or news report keeps its own work.
        if kind != 'preprintOf':
            continue
        edge_ok = any((own_key, target, kind) in verified_edges for own_key in own_keys)
        if not edge_ok:
            continue
        target_wid = key_to_work.get(target)
        if target_wid is None:
            continue
        targets.append(target_wid)
    other = sorted({wid for wid in targets if wid != own})
    if own is not None:
        if other:
            return 'review', own
        return 'attach', own
    if len(set(targets)) == 1:
        return 'attach', targets[0]
    if len(set(targets)) > 1:
        return 'review', None
    return 'new', None
