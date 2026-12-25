"""PubMed ESummary synthetic JSON parser (metadata only, no abstract)."""
from ._common import ParseError, clean_text, date_parts, json_doc
from ..identity import doi_key, pmid_key
from ..types import Candidate

MAX_ITEMS = 100


def _date(raw):
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    parts = text.split()
    year = parts[0]
    if not year.isdigit() or len(year) != 4:
        return None
    if len(parts) == 1:
        return year
    months = {m: i for i, m in enumerate(
        ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], 1)}
    month = months.get(parts[1][:3])
    if not month:
        return None
    if len(parts) >= 3 and parts[2].isdigit():
        try:
            date_parts([[int(year), month, int(parts[2])]])
        except (ValueError, TypeError):
            pass
        if 1 <= int(parts[2]) <= 31:
            return f'{year}-{month:02d}-{int(parts[2]):02d}'
    return f'{year}-{month:02d}'


def _record(item):
    if not isinstance(item, dict):
        raise ParseError('bad_uid')
    try:
        pmid = pmid_key(str(item.get('uid')))
    except ValueError:
        raise ParseError('bad_uid') from None
    title = clean_text(item.get('title'), 512)
    if not title:
        raise ParseError('bad_uid')
    authors = []
    for author in item.get('authors') or []:
        if isinstance(author, dict):
            name = clean_text(author.get('name'), 256)
            if name:
                authors.append(name)
        if len(authors) >= 20:
            break
    keys = [('pmid', pmid)]
    for ident in item.get('articleids') or []:
        if not isinstance(ident, dict) or ident.get('idtype') != 'doi':
            continue
        try:
            keys.append(('doi', doi_key(str(ident.get('value')))))
        except ValueError:
            pass
    url = f'https://pubmed.ncbi.nlm.nih.gov/{pmid}/'
    payload = {
        'title': title, 'authors': authors, 'source': 'pubmed', 'url': url,
        'published': _date(item.get('pubdate')), 'updated': None,
        'type': 'journal', 'review': 'unknown', 'abstract': None,
        'rights': {'display': True}, 'locations': [], 'language': None,
        'metadata': {'journal': clean_text(item.get('fulljournalname') or item.get('source'), 256)},
    }
    return Candidate(
        source='pubmed', keys=tuple(dict.fromkeys(keys)), edition=f'pmid:{pmid}',
        payload=payload, relations=(), level='citation',
    )


def parse(data, expected_ids=None):
    try:
        doc = json_doc(data)
    except ParseError as err:
        return [], [(0, err.code)], None
    if not isinstance(doc, dict):
        return [], [(0, 'bad_envelope')], None
    result = doc.get('result')
    if not isinstance(result, dict):
        return [], [(0, 'bad_envelope')], None
    uids = result.get('uids')
    if not isinstance(uids, list) or len(uids) > MAX_ITEMS:
        return [], [(0, 'bad_envelope')], None
    expected = None
    search = doc.get('esearchresult')
    if expected_ids is not None:
        expected = [str(x) for x in expected_ids]
        if isinstance(search, dict) and isinstance(search.get('idlist'), list):
            requested = [str(x) for x in search['idlist']]
            if requested != expected:
                return [], [(0, 'id_mismatch')], None
    elif isinstance(search, dict) and isinstance(search.get('idlist'), list):
        expected = [str(x) for x in search['idlist']]
    issues = []
    candidates, seen = [], set()
    by_uid = {str(uid): result.get(str(uid)) for uid in uids}
    for index, uid in enumerate([str(u) for u in uids], 1):
        if expected is not None and uid not in expected:
            issues.append((index, 'id_mismatch'))
            continue
        item = by_uid.get(uid)
        if item is None:
            issues.append((index, 'id_mismatch'))
            continue
        try:
            candidate = _record(item)
        except (ParseError, ValueError):
            issues.append((index, 'bad_uid'))
            continue
        if str(item.get('uid')) != uid:
            issues.append((index, 'id_mismatch'))
            continue
        if candidate.edition in seen:
            issues.append((index, 'duplicate'))
            continue
        seen.add(candidate.edition)
        candidates.append(candidate)
    if expected is not None:
        for uid in expected:
            if uid not in {c.edition.split(':', 1)[1] for c in candidates}:
                issues.append((0, 'id_mismatch'))
    return candidates, issues, None
