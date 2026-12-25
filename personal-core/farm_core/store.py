from contextlib import closing
import os
from pathlib import Path
import sqlite3

DB = 'core.sqlite3'
APP = 0x4641524D
VERSION = 5
V1 = ("CREATE TABLE core_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
      "INSERT INTO core_meta VALUES ('format','farm-core')")
V2 = (
    'CREATE TABLE schedule_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), rev INTEGER NOT NULL CHECK(rev>=0))',
    'INSERT INTO schedule_state VALUES(1,0)',
    'CREATE TABLE schedule_rule (rule_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), effective_from TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(rule_id,version))',
    'CREATE INDEX rule_effective ON schedule_rule(rule_id,effective_from,version)',
    "CREATE TABLE schedule_exception (rule_id TEXT NOT NULL, local_day TEXT NOT NULL, slot_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('cancel','override')), payload TEXT, origin_version INTEGER NOT NULL, PRIMARY KEY(rule_id,local_day,slot_id), FOREIGN KEY(rule_id,origin_version) REFERENCES schedule_rule(rule_id,version), CHECK((action='cancel' AND payload IS NULL) OR (action='override' AND payload IS NOT NULL)))",
    'CREATE TABLE schedule_receipt (operation_id TEXT PRIMARY KEY NOT NULL, request_digest TEXT NOT NULL, applied_rev INTEGER NOT NULL UNIQUE, rule_id TEXT NOT NULL, action TEXT NOT NULL, applied_at_utc TEXT NOT NULL)',
)
SCHEMAS = {
    1: V1,
    2: V1 + V2,
}
from .feed_schema import V3 as _V3
from .feed_v4 import V4 as _V4
from .research_schema import V5 as _V5
SCHEMAS[3] = V1 + V2 + _V3
SCHEMAS[4] = V1 + V2 + _V3 + _V4
SCHEMAS[5] = V1 + V2 + _V3 + _V4 + _V5

class StoreError(Exception):
    pass

def _check_root(root: Path):
    if not root.is_absolute() or not root.is_dir() or root.resolve() != root:
        raise StoreError('invalid_root')
    stat = root.stat()
    if stat.st_uid != os.getuid() or stat.st_mode & 0o077:
        raise StoreError('private_root_required')
    for parent in (root, *root.parents):
        git = parent / '.git'
        if ((parent / '.obsidian').exists() or git.is_file() or (git / 'HEAD').exists()
                or (parent == root and git.exists())):
            raise StoreError('workspace_not_allowed')

def _db_path(root):
    _check_root(root)
    path = root / DB
    if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
        raise StoreError('invalid_store')
    if path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise StoreError('private_store_required')
    return path

def _open(path, mode, timeout):
    db = sqlite3.connect(path.as_uri() + '?mode=' + mode, uri=True,
                         timeout=timeout, isolation_level=None)
    try:
        db.execute('PRAGMA foreign_keys=ON')
        if db.execute('PRAGMA foreign_keys').fetchone() != (1,):
            raise StoreError('foreign_keys_required')
        return db
    except BaseException:
        db.close()
        raise

_EXPECTED = {}


def _normalize_sql(sql):
    return ' '.join((sql or '').split())


def _expected_structure(version):
    if version in _EXPECTED:
        return _EXPECTED[version]
    db = sqlite3.connect(':memory:')
    try:
        for statement in SCHEMAS[version]:
            db.execute(statement)
        tables = {}
        indexes = {}
        for name, sql in db.execute("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"):
            tables[name] = _normalize_sql(sql)
        for name, sql in db.execute("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"):
            indexes[name] = _normalize_sql(sql)
    finally:
        db.close()
    _EXPECTED[version] = (tables, indexes)
    return _EXPECTED[version]


def verify_version(db, version):
    if db.execute('PRAGMA application_id').fetchone() != (APP,):
        raise StoreError('wrong_application')
    if db.execute('PRAGMA user_version').fetchone() != (version,):
        raise StoreError('unsupported_version')
    if version not in SCHEMAS:
        raise StoreError('unsupported_version')
    schema = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='core_meta'").fetchone()
    if schema != (V1[0],):
        raise StoreError('wrong_schema')
    if db.execute("SELECT value FROM core_meta WHERE key='format'").fetchall() != [('farm-core',)]:
        raise StoreError('missing_format')
    expected_tables, expected_indexes = _expected_structure(version)
    actual_tables = {
        name: _normalize_sql(sql)
        for name, sql in db.execute("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    }
    if actual_tables != expected_tables:
        raise StoreError('wrong_schema')
    actual_indexes = {
        name: _normalize_sql(sql)
        for name, sql in db.execute("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL")
    }
    if actual_indexes != expected_indexes:
        raise StoreError('wrong_schema')

def _verify(db):
    verify_version(db, VERSION)

def connect(root: Path, *, writable=False, timeout=1.0, version=None):
    db = _open(_db_path(root), 'rw' if writable else 'ro', timeout)
    try:
        verify_version(db, version if version is not None else VERSION)
        return db
    except BaseException:
        db.close()
        raise

def initialize(root: Path):
    _check_root(root)
    path = root / DB
    if path.exists() or path.is_symlink():
        with closing(connect(root)):
            return
    if any(root.iterdir()):
        raise StoreError('empty_root_required')
    path.touch(mode=0o600, exist_ok=False)
    with closing(_open(path, 'rw', 1.0)) as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            for statement in SCHEMAS[2]:
                db.execute(statement)
            db.execute(f'PRAGMA application_id={APP}')
            db.execute('PRAGMA user_version=2')
            from .feed_schema import apply_v3
            apply_v3(db)
            from .feed_v4 import apply_v4
            apply_v4(db)
            from .research_schema import apply_v5
            apply_v5(db)
            _verify(db)
            db.execute('COMMIT')
        except BaseException:
            if db.in_transaction:
                db.execute('ROLLBACK')
            raise
