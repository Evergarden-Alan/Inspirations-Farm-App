"""Immutable value objects shared by B2 pure functions."""
from dataclasses import dataclass, field
from types import MappingProxyType


def _freeze(value):
    if isinstance(value, dict):
        return MappingProxyType({str(k): _freeze(v) for k, v in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(v) for v in value)
    if isinstance(value, set):
        return frozenset(_freeze(v) for v in value)
    return value


def _plain(value):
    if isinstance(value, MappingProxyType):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, tuple):
        return [_plain(v) for v in value]
    if isinstance(value, frozenset):
        return sorted(_plain(v) for v in value)
    return value


def payload_json(candidate):
    """Explicit JSON-safe projection of a frozen payload (never repr/default=str)."""
    return _plain(candidate.payload)


@dataclass(frozen=True)
class Candidate:
    """One source record as seen in an immutable snapshot.

    source: source id such as 'arxiv', 'crossref', 'pubmed', 'mit-news'.
    keys: trusted keys of this edition, tuples of (namespace, value).
    edition: human-readable edition id, e.g. 'arxiv:2612.00001v2'.
    payload: evidence payload; stored read-only.
    relations: explicit relations as (kind, target_key) pairs. A mentioned DOI
        is a relation target, never a trusted key of this edition.
    """

    source: str
    keys: tuple
    edition: str
    payload: dict = field(default_factory=dict)
    relations: tuple = ()
    level: str = 'citation'

    def __post_init__(self):
        if not isinstance(self.source, str) or not self.source:
            raise ValueError('invalid_source')
        if not isinstance(self.edition, str) or not self.edition:
            raise ValueError('invalid_edition')
        if not isinstance(self.payload, dict):
            raise ValueError('invalid_payload')
        if self.level not in ('citation', 'abstract', 'full'):
            raise ValueError('invalid_level')
        object.__setattr__(self, 'keys', tuple(tuple(k) for k in self.keys))
        object.__setattr__(self, 'relations', tuple(tuple(r) for r in self.relations))
        object.__setattr__(self, 'payload', _freeze(self.payload))
