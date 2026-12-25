"""Crossref synthetic JSON parser."""
from ._common import ParseError, clean_text, date_parts, json_doc, safe_https
from ..identity import doi_key
from ..types import Candidate

MAX_ITEMS = 100


def _work(item):
    if not isinstance(item, dict):
        raise ParseError('bad_work')
    doi = doi_key(item.get('DOI'))
    titles = item.get('title')
    if isinstance(titles, list):
        title = titles[0] if titles else None
    else:
        title = titles
    title = clean_text(title, 512)
    if not title:
        raise ParseError('bad_work')
    kind = item.get('type')
    if not isinstance(kind, str) or not kind:
        raise ParseError('bad_work')
    authors = []
    for author in item.get('author') or []:
        if not isinstance(author, dict):
            continue
        given = clean_text(author.get('given'), 128)
        family = clean_text(author.get('family'), 128)
        name = ' '.join(part for part in (given, family) if part)
        if name:
            authors.append(name)
        if len(authors) >= 20:
            break
    published = date_parts((item.get('issued') or {}).get('date-parts'))
    updated = date_parts((item.get('indexed') or {}).get('date-parts'))
    url = safe_https(item.get('URL')) or f'https://doi.org/{doi}'
    relations = []
    update_to = item.get('update-to')
    if isinstance(update_to, list):
        for target in update_to:
            if not isinstance(target, dict):
                continue
            try:
                target_doi = doi_key(target.get('DOI'))
            except ValueError:
                continue
            if target_doi:
                relations.append(('corrects', ('doi', target_doi)))
    payload = {
        'title': title, 'authors': authors, 'source': 'crossref',
        'url': url, 'published': published, 'updated': updated,
        'type': 'journal' if kind in ('journal-article', 'journal-issue') else 'other',
        'review': 'unknown', 'abstract': None,
        'rights': {'display': True}, 'locations': [], 'language': None,
        'metadata': {'crossref_type': kind},
    }
    return Candidate(
        source='crossref', keys=(('doi', doi),), edition=f'doi:{doi}',
        payload=payload, relations=tuple(relations), level='citation',
    )


def parse(data):
    try:
        doc = json_doc(data)
    except ParseError as err:
        return [], [(0, err.code)], None
    if not isinstance(doc, dict) or doc.get('status') != 'ok' or not isinstance(doc.get('message'), dict):
        return [], [(0, 'bad_envelope')], None
    message = doc['message']
    items = message.get('items')
    if items is None and 'DOI' in message:
        items = [message]
    if not isinstance(items, list) or len(items) > MAX_ITEMS:
        return [], [(0, 'bad_envelope')], None
    next_hint = message.get('next-cursor')
    if next_hint is not None and (not isinstance(next_hint, str) or len(next_hint) > 256):
        next_hint = None
    candidates, issues, seen = [], [], set()
    for index, item in enumerate(items, 1):
        try:
            candidate = _work(item)
        except (ParseError, ValueError):
            issues.append((index, 'bad_work'))
            continue
        if candidate.edition in seen:
            issues.append((index, 'duplicate'))
            continue
        seen.add(candidate.edition)
        candidates.append(candidate)
    return candidates, issues, next_hint
