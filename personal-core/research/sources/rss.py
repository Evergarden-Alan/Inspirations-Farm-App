"""MIT News RSS synthetic parser. Keeps only source, title, link, time, GUID."""
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from ._common import ParseError, clean_text, reject_error_children, safe_https, text_of, xml_root
from ..identity import news_key
from ..types import Candidate

MAX_ITEMS = 100


def _pub_date(raw):
    if not raw:
        return None
    try:
        parsed = parsedate_to_datetime(raw)
    except (TypeError, ValueError):
        raise ParseError('bad_date') from None
    if parsed.tzinfo is None:
        raise ParseError('bad_date')
    return parsed.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _item(elem):
    title = clean_text(text_of(elem, 'title'), 512)
    if not title:
        raise ParseError('bad_item')
    link = safe_https(text_of(elem, 'link'))
    if not link:
        raise ParseError('bad_item')
    guid = clean_text(text_of(elem, 'guid'), 512) or link
    try:
        _, value = news_key('mit-news', guid)
    except ValueError:
        raise ParseError('bad_item') from None
    payload = {
        'title': title, 'authors': [], 'source': 'mit-news', 'url': link,
        'published': _pub_date(text_of(elem, 'pubDate')), 'updated': None,
        'type': 'news', 'review': 'unknown', 'abstract': None,
        'rights': {'display': True}, 'locations': [], 'language': None,
        'metadata': {},
    }
    relations = []
    for rel in elem.findall('{http://www.w3.org/2005/Atom}link'):
        if rel.attrib.get('rel') != 'related':
            continue
        href = safe_https(rel.attrib.get('href'))
        if href and href.startswith('https://doi.org/'):
            relations.append(('reports', ('doi', href[len('https://doi.org/'):].lower())))
    return Candidate(
        source='mit-news', keys=(('news', value),),
        edition=f'news:{value}', payload=payload,
        relations=tuple(relations), level='citation',
    )


def parse(data):
    try:
        root = xml_root(data, 'rss')
    except ParseError as err:
        return [], [(0, err.code)], None
    channel = root.find('channel')
    if channel is None:
        return [], [(0, 'bad_envelope')], None
    try:
        reject_error_children(channel, ('error',))
    except ParseError as err:
        return [], [(0, err.code)], None
    items = channel.findall('item')
    if len(items) > MAX_ITEMS:
        return [], [(0, 'too_many_items')], None
    candidates, issues, seen = [], [], set()
    for index, elem in enumerate(items, 1):
        try:
            candidate = _item(elem)
        except (ParseError, ValueError):
            issues.append((index, 'bad_item'))
            continue
        if candidate.edition in seen:
            issues.append((index, 'duplicate'))
            continue
        seen.add(candidate.edition)
        candidates.append(candidate)
    return candidates, issues, None
