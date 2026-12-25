from contextlib import closing
from pathlib import Path
from shutil import disk_usage
from tempfile import TemporaryDirectory
from .store import DB, StoreError, VERSION, _check_root, _db_path, _open, _verify, connect, verify_version

def _check(db, version=VERSION):
    verify_version(db, version)
    if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
        raise StoreError('integrity_check_failed')
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise StoreError('foreign_key_check_failed')
    if version >= 2:
        from .feed_schema import inventory
        return inventory(db, 3 if version >= 3 else 2) if version != 4 else inventory(db, 4)
    return db.execute('SELECT key,value FROM core_meta ORDER BY key').fetchall()

def _copy(source, target, version=VERSION):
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
        with closing(connect(source, version=version)) as src, closing(_open(path, 'rw', 1.0)) as dst:
            expected = _check(src, version)
            src.backup(dst)
            if _check(dst, version) != expected:
                raise StoreError('copy_mismatch')
        target.mkdir(mode=0o700)
        path.rename(target / DB)

def backup(source, target, *, version=VERSION):
    _copy(source, target, version)

def restore(source, target, *, version=VERSION):
    _copy(source, target, version)
