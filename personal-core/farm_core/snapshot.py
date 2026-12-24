from contextlib import closing
from pathlib import Path
from shutil import disk_usage
from tempfile import TemporaryDirectory
from .store import DB, StoreError, _check_root, _db_path, _open, _verify, connect

def _check(db):
    _verify(db)
    if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
        raise StoreError('integrity_check_failed')
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise StoreError('foreign_key_check_failed')
    return db.execute('SELECT key,value FROM core_meta ORDER BY key').fetchall()

def _copy(source, target):
    if not target.is_absolute() or source == target or source in target.parents or target in source.parents:
        raise StoreError('overlapping_paths')
    _check_root(target.parent)
    if target.exists() or target.is_symlink():
        raise FileExistsError('target_exists')
    if disk_usage(target.parent).free < _db_path(source).stat().st_size * 2:
        raise StoreError('insufficient_space')
    with TemporaryDirectory(dir=target.parent) as scratch:
        stage = Path(scratch) / 'verified'
        stage.mkdir(mode=0o700)
        path = stage / DB
        path.touch(mode=0o600, exist_ok=False)
        with closing(connect(source)) as src, closing(_open(path, 'rw', 1.0)) as dst:
            expected = _check(src)
            src.backup(dst)
            if _check(dst) != expected:
                raise StoreError('copy_mismatch')
        target.mkdir(mode=0o700)
        path.rename(target / DB)

def backup(source, target):
    _copy(source, target)

def restore(source, target):
    _copy(source, target)
