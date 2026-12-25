"""arXiv Atom synthetic parser."""
from ._common import (ParseError, clean_text, iso_time, reject_error_children, text_of, xml_root)
from ..identity import arxiv_key, doi_key
from ..types import Candidate

NS = '{http://www.w3.org/2005/Atom}'
ARXIV = '{http://arxiv.org/schemas/atom}'
MAX_ENTRIES = 100


def _entry(elem):
    raw_id = text_of(elem, NS + 'id')
    if not raw_id:
        raise ParseError('bad_entry')
    base, version = arxiv_key(raw_id)
    if version is None:
        raise ParseError('bad_entry')
    edition = f'arxiv:{base}v{version}'
    title = clean_text(text_of(elem, NS + 'title'), 512)
    if not title:
        raise ParseError('bad_entry')
    summary = clean_text(text_of(elem, NS + 'summary'), 20000)
    authors = []
    for author in elem.findall(NS + 'author'):
        name = clean_text(text_of(author, NS + 'name'), 256)
        if name:
            authors.append(name)
        if len(authors) >= 20:
            break
    updated = iso_time(text_of(elem, NS + 'updated'))
    published = iso_time(text_of(elem, NS + 'published'))
    doi_raw = text_of(elem, ARXIV + 'doi')
    doi = None
    if doi_raw:
        doi = doi_key(doi_raw)
    journal = clean_text(text_of(elem, ARXIV + 'journal_ref'), 256)
    categories = [clean_text(c.attrib.get('term'), 64) for c in elem.findall(NS + 'category')]
    categories = [c for c in categories if c]
    payload = {
        'title': title, 'authors': authors, 'source': 'arxiv',
        'url': f'https://arxiv.org/abs/{base}v{version}',
        'published': published, 'updated': updated, 'type': 'preprint',
        'review': 'unknown', 'abstract': summary, 'rights': {'display': True},
        'locations': [], 'language': None,
        'metadata': {
            'journal_ref': journal,
            'categories': categories,
        },
    }
    relations = ()
    if doi:
        relations = (('preprintOf', ('doi', doi)),)
        payload['metadata']['doi'] = doi
    level = 'abstract' if summary else 'citation'
    return Candidate(
        source='arxiv', keys=(('arxiv', base),), edition=edition,
        payload=payload, relations=relations, level=level,
    )


def parse(data):
    try:
        root = xml_root(data, NS + 'feed')
    except ParseError as err:
        return [], [(0, err.code)], None
    try:
        reject_error_children(root, ('error',))
    except ParseError as err:
        return [], [(0, err.code)], None
    entries = root.findall(NS + 'entry')
    if len(entries) > MAX_ENTRIES:
        return [], [(0, 'too_many_entries')], None
    candidates = []
    issues = []
    seen = set()
    for index, elem in enumerate(entries, 1):
        try:
            candidate = _entry(elem)
        except (ParseError, ValueError):
            issues.append((index, 'bad_entry'))
            continue
        if candidate.edition in seen:
            issues.append((index, 'duplicate'))
            continue
        seen.add(candidate.edition)
        candidates.append(candidate)
    return candidates, issues, None
