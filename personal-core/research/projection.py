"""Single normalized projection from parsed candidates to ranking records (H3)."""
from datetime import datetime, timezone
from .types import payload_json

PERSISTENT_FIELDS = ('title', 'authors', 'source', 'url', 'published', 'updated',
                     'type', 'review', 'abstract', 'rights', 'locations', 'language')
TRUSTED_SOURCES = frozenset({'arxiv', 'crossref', 'pubmed', 'mit-news'})


def public_fields(raw):
    """Whitelist of the 31 persistent payload fields; drops internal metadata."""
    out = {}
    for key in PERSISTENT_FIELDS:
        value = raw.get(key)
        if key == 'authors' and isinstance(value, (list, tuple)):
            out[key] = list(value[:20])
        elif key == 'rights' and isinstance(value, dict):
            out[key] = {'display': value.get('display') is True}
        elif key == 'locations' and isinstance(value, (list, tuple)):
            out[key] = list(value)
        else:
            out[key] = value
    return out


def persistent_payload(candidate):
    """Project parsed payload onto the 31 persistent fields; drop internal metadata."""
    raw = payload_json(candidate)
    out = {}
    for key in PERSISTENT_FIELDS:
        value = raw.get(key)
        if key == 'authors' and isinstance(value, list):
            out[key] = list(value[:20])
        elif key == 'rights' and isinstance(value, dict):
            out[key] = {'display': value.get('display') is True}
        elif key == 'locations' and isinstance(value, list):
            out[key] = list(value)
        else:
            out[key] = value
    return out


def project_candidate(candidate, *, wid, vid=None, method=None, relevance=0, internal=None):
    """Build the ranking/evidence record consumed by eligible/match/classify/sort_key."""
    raw = payload_json(candidate)
    payload = persistent_payload(candidate)
    meta = internal if isinstance(internal, dict) else (raw.get('metadata') or {})
    if method is None:
        method = bool(meta.get('method'))
    return {
        'wid': wid,
        'vid': vid or f'{wid}:1',
        'edition': candidate.edition,
        'level': candidate.level,
        'status': 'active',
        'type': payload['type'],
        'title': payload['title'],
        'abstract': payload['abstract'],
        'published': payload['published'],
        'updated': payload['updated'] or payload['published'],
        'url': payload['url'],
        'source': payload['source'],
        'authors': payload['authors'],
        'rights': payload['rights'],
        'locations': payload['locations'],
        'language': payload['language'],
        'trusted_source': candidate.source in TRUSTED_SOURCES,
        'method': method,
        'relevance': relevance,
    }
