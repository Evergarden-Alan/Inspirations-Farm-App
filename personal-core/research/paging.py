"""Structured cursors bound to a content-free snapshot fingerprint (E1)."""
import base64
import hashlib
import json

MAX_CURSOR = 512


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(value):
    return hashlib.sha256(canonical(value).encode('utf-8')).hexdigest()


def token(snapshot, filters, offset):
    raw = canonical([snapshot, digest(filters), offset]).encode('utf-8')
    return base64.urlsafe_b64encode(raw).decode('ascii')


def offset_for(cursor, snapshot, filters):
    if cursor is None:
        return 0
    try:
        if not isinstance(cursor, str) or not 0 < len(cursor) <= MAX_CURSOR:
            raise ValueError('invalid')
        decoded = json.loads(base64.urlsafe_b64decode(cursor.encode('ascii')).decode('utf-8'))
        if (not isinstance(decoded, list) or len(decoded) != 3
                or not isinstance(decoded[0], str) or not isinstance(decoded[1], str)
                or type(decoded[2]) is not int or not 0 < decoded[2] <= 100000):
            raise ValueError('invalid')
        if token(decoded[0], filters, decoded[2]) != cursor:
            raise ValueError('invalid')
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise ValueError('invalid') from None
    if decoded[0] != snapshot:
        raise ValueError('snapshot_changed')
    return decoded[2]
