from collections import Counter
from datetime import date
import re


def deadline(raw):
    if raw in ('长期', '长期有效'):
        return 'long_term', None
    if raw == '招满即止':
        return 'until_filled', None
    if raw and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', raw):
        try:
            return 'date', date.fromisoformat(raw).isoformat()
        except ValueError:
            pass
    return 'unknown', None


def match_report(data, day, items):
    # 合成格式 v1；先验整份边界，再决定哪些块可用。
    if data is None:
        return {}, [('digest', 0, 'missing')]
    try:
        lines = data.decode('utf-8').splitlines()
    except UnicodeError:
        return {}, [('digest', 0, 'encoding')]
    head = re.fullmatch(r'科研助理日报 ([0-9-]{10}) 新增 ([0-9]{1,4}) 条', lines[0] if lines else '')
    if not head or head[1] != day:
        return {}, [('digest', 1, 'header')]
    n = int(head[2])
    if len(lines) != 1 + 4*n:
        return {}, [('digest', 0, 'structure')]
    blocks = []
    for i in range(n):
        k = 1 + 4*i
        title, city, req, link = lines[k:k+4]
        if (not title.startswith(f'{i+1}. ') or not title[len(f'{i+1}. '):].strip()
                or not city.startswith('城市：') or not req.startswith('关键要求：')
                or not link.startswith('来源：') or not link[3:].strip()):
            return {}, [('digest', k+1, 'structure')]
        blocks.append((k+1, link[3:].strip(), city[3:].strip(), req[5:].strip()))
    counts = Counter(b[1] for b in blocks)
    result, issues = {}, []
    for line, url, city, req in blocks:
        if counts[url] != 1 or url not in items:
            issues.append(('digest', line, 'duplicate' if counts[url] > 1 else 'unmatched'))
            continue
        evidence = {'line': line}
        for key, value, cap in [('city', city, 40), ('requirement', req, 512)]:
            if not value or value in ('未知', '待核验', '-') or len(value) > cap:
                issues.append(('digest', line, key))
                value = None
            evidence[key] = value
        result[url] = evidence
    return result, issues
