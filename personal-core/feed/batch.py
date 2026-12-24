from dataclasses import asdict, dataclass
from datetime import date
import hashlib
import json
import re
from .digest import match_report
from .ledger import merge_ledger


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def sha(data):
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class Seal:
    run_id: str
    seq: int
    day: str
    ok: int | None
    total: int | None
    delivery: str
    ledger_hash: str
    report_hash: str | None


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('duplicate_key')
    return obj


def _invalid(value):
    raise ValueError('nonfinite')


def prepare(seal, ledger, report):
    if (type(seal) is not Seal or type(seal.run_id) is not str
            or not re.fullmatch(r'job-[A-Za-z0-9_-]{1,60}', seal.run_id)
            or type(seal.seq) is not int or not 1 <= seal.seq < 2**63
            or type(seal.day) is not str or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', seal.day)
            or seal.delivery not in ('unknown', 'sent', 'failed', 'skipped')
            or not ((seal.ok is seal.total is None) or
                    (type(seal.ok) is type(seal.total) is int and 0 <= seal.ok <= seal.total <= 10000 and seal.total > 0))):
        raise ValueError('invalid_seal')
    try:
        date.fromisoformat(seal.day)
    except ValueError:
        raise ValueError('invalid_seal') from None
    if (type(ledger) is not bytes or len(ledger) > 4*1024*1024 or sha(ledger) != seal.ledger_hash
            or (report is None and seal.report_hash is not None)
            or (report is not None and (type(report) is not bytes or len(report) > 512*1024
                                        or sha(report) != seal.report_hash))):
        raise ValueError('unsealed_input')
    fingerprint = sha(encode(['jobs-v1', asdict(seal)]).encode())
    try:
        doc = json.loads(ledger.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_invalid)
        encode(doc).encode('utf-8')
        if not isinstance(doc, dict) or not isinstance(doc.get('items'), list) or len(doc['items']) > 5000:
            raise ValueError('shape')
        items, rows = merge_ledger({}, doc)
    except (ValueError, RecursionError, OverflowError):
        raise ValueError('invalid_ledger') from None
    issues = [('ledger', line, code) for line, code in rows]
    for item in items.values():
        for key, cap in [('sourceUrl', 2048), ('title', 512), ('org', 256), ('deadlineRaw', 256)]:
            value = item[key] or ''
            if len(value) > cap or any(ord(ch) < 32 for ch in value):
                raise ValueError('field_limit')
        if item['firstSeenDate'] > seal.day:
            raise ValueError('future_first_seen')
    matches, warnings = match_report(report, seal.day, items)
    issues.extend(warnings)
    if seal.ok == 0 or (not items and rows):
        status, items, matches = 'failed', {}, {}
    elif issues or seal.ok is None or seal.ok < seal.total:
        status = 'partial'
    else:
        status = 'complete'
    return fingerprint, items, matches, issues, status
