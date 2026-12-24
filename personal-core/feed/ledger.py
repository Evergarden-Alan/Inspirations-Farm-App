from datetime import date
from urllib.parse import urlsplit


def merge_ledger(previous, document):
    if not isinstance(document, dict) or not isinstance(document.get('items'), list):
        raise ValueError('invalid_ledger')
    pending, conflicts, issues = {}, set(), []
    for line, row in enumerate(document['items'], 1):
        required = ('url', 'org', 'title', 'first_seen')
        if not isinstance(row, dict) or not all(
            isinstance(row.get(key), str) and row[key].strip() for key in required
        ):
            issues.append((line, 'fields'))
            continue
        url = row['url'].strip()
        try:
            parts = urlsplit(url)
            if parts.scheme not in ('https', 'http') or not parts.hostname:
                raise ValueError('url')
        except ValueError:
            issues.append((line, 'url'))
            continue
        first = row['first_seen'].strip()
        try:
            if date.fromisoformat(first).isoformat() != first:
                raise ValueError('date')
        except ValueError:
            issues.append((line, 'date'))
            continue
        deadline = row.get('deadline')
        if deadline is not None and not isinstance(deadline, str):
            issues.append((line, 'fields'))
            continue
        item = dict(sourceKey=url, sourceUrl=url, title=row['title'].strip(),
                    org=row['org'].strip(), firstSeenDate=first,
                    deadlineRaw=(deadline or '').strip() or None)
        if url in conflicts:
            continue
        if url in pending and pending[url] != item:
            conflicts.add(url)
            del pending[url]
            issues.append((line, 'conflict'))
            continue
        pending[url] = item
    result = dict(previous)
    for url, item in pending.items():
        if url in previous:
            item['firstSeenDate'] = min(previous[url]['firstSeenDate'], item['firstSeenDate'])
        result[url] = item
    return result, issues
