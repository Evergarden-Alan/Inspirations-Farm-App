from contextlib import closing
import os
from pathlib import Path
import sqlite3

DB = 'core.sqlite3'
APP = 0x4641524D
VERSION = 1
V1 = ("CREATE TABLE core_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
      "INSERT INTO core_meta VALUES ('format','farm-core')")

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

def _verify(db):
    if db.execute('PRAGMA application_id').fetchone() != (APP,):
        raise StoreError('wrong_application')
    if db.execute('PRAGMA user_version').fetchone() != (VERSION,):
        raise StoreError('unsupported_version')
    schema = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='core_meta'").fetchone()
    if schema != (V1[0],):
        raise StoreError('wrong_schema')
    if db.execute("SELECT value FROM core_meta WHERE key='format'").fetchall() != [('farm-core',)]:
        raise StoreError('missing_format')

def connect(root: Path, *, writable=False, timeout=1.0):
    db = _open(_db_path(root), 'rw' if writable else 'ro', timeout)
    try:
        _verify(db)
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
            for statement in V1:
                db.execute(statement)
            db.execute(f'PRAGMA application_id={APP}')
            db.execute(f'PRAGMA user_version={VERSION}')
            _verify(db)
            db.execute('COMMIT')
        except BaseException:
            if db.in_transaction:
                db.execute('ROLLBACK')
            raise
