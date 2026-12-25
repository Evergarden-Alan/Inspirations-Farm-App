"""Shared bounded parsing helpers for synthetic research sources."""
from datetime import date, datetime, timezone
import io
import json
import re
import xml.etree.ElementTree as ET

MAX_BYTES = 2 * 1024 * 1024
MAX_DEPTH = 64
MAX_ELEMENTS = 20000
_DTD = re.compile(r'<!(?:DOCTYPE|ENTITY)\b', re.IGNORECASE)
_DATE_TIME = re.compile(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$'
)
_DATE = re.compile(r'^\d{4}(?:-\d{2}){0,2}$')


class ParseError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def utf8(data):
    if not isinstance(data, (bytes, bytearray)) or len(data) > MAX_BYTES:
        raise ParseError('bad_envelope')
    if not data:
        raise ParseError('bad_envelope')
    try:
        text = bytes(data).decode('utf-8')
    except UnicodeDecodeError:
        raise ParseError('bad_envelope') from None
    import re
    declared = re.search(r'^<\?xml[^>]*encoding\s*=\s*["\']([^"\']+)', text)
    if declared and declared.group(1).lower() not in ('utf-8', 'utf8'):
        raise ParseError('bad_envelope')
    return text


def xml_root(data, expected):
    text = utf8(data)
    if _DTD.search(text):
        raise ParseError('bad_envelope')
    try:
        stream = io.BytesIO(bytes(data))
        depth = 0
        count = 0
        root = None
        for event, elem in ET.iterparse(stream, events=('start', 'end')):
            if event == 'start':
                count += 1
                depth += 1
                if count > MAX_ELEMENTS or depth > MAX_DEPTH:
                    raise ParseError('bad_envelope')
                if root is None:
                    root = elem
            else:
                depth -= 1
    except ParseError:
        raise
    except (ET.ParseError, ValueError, RecursionError):
        raise ParseError('bad_envelope') from None
    if root is None or root.tag != expected:
        raise ParseError('bad_envelope')
    return root


def reject_error_children(root, local_names):
    """Malformed envelopes may carry an explicit error element."""
    for child in list(root):
        local = child.tag.split('}')[-1]
        if local in local_names:
            raise ParseError('bad_envelope')


def text_of(elem, tag):
    if elem is None:
        return None
    child = elem.find(tag)
    if child is None:
        return None
    return ''.join(child.itertext()).strip()


def clean_text(value, limit):
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    if len(value) > limit:
        raise ParseError('field_limit')
    return value


def iso_time(value):
    if value is None or value == '':
        return None
    if not _DATE_TIME.fullmatch(value):
        raise ParseError('bad_date')
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise ParseError('bad_date') from None
    if parsed.tzinfo is None:
        raise ParseError('bad_date')
    return parsed.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def date_parts(value):
    """Crossref date-parts with preserved precision; None when absent."""
    if not isinstance(value, list) or not value or not isinstance(value[0], list):
        return None
    parts = value[0]
    if not parts or not all(type(x) is int for x in parts):
        return None
    if len(parts) > 3 or parts[0] < 1000 or parts[0] > 9999:
        return None
    year = f'{parts[0]:04d}'
    if len(parts) == 1:
        return year
    if not 1 <= parts[1] <= 12:
        return None
    if len(parts) == 2:
        return f'{year}-{parts[1]:02d}'
    day_valid = True
    try:
        date(parts[0], parts[1], parts[2])
    except ValueError:
        day_valid = False
    if not day_valid:
        return None
    return f'{year}-{parts[1]:02d}-{parts[2]:02d}'


def _unique(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ParseError('bad_envelope')
        obj[key] = value
    return obj


def _constant(_value):
    raise ParseError('bad_envelope')


def json_doc(data):
    text = utf8(data)
    try:
        return json.loads(text, object_pairs_hook=_unique, parse_constant=_constant)
    except ParseError:
        raise
    except (ValueError, RecursionError):
        raise ParseError('bad_envelope') from None


def safe_https(raw):
    if not isinstance(raw, str):
        return None
    value = raw.strip()
    if not value.startswith('https://') or any(ch.isspace() or ord(ch) < 32 for ch in value):
        return None
    try:
        from urllib.parse import urlsplit
        parts = urlsplit(value)
    except ValueError:
        return None
    if parts.scheme != 'https' or not parts.hostname or parts.username or parts.password:
        return None
    return value
