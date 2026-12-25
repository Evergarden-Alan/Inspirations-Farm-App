from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from .snapshot import _copy
from .store import APP, DB, SCHEMAS, StoreError, VERSION, _open, connect, verify_version

V2_DDL = SCHEMAS[2][len(SCHEMAS[1]):]
# Keep the legacy explicit v1->v2 maintenance path even though the runtime is v3;
# it produces a verified historical v2 copy for later upgrade_jobs().

def upgrade(source, backup_dir: Path, target: Path):
    """Explicit maintenance path: v1 source -> verified backup -> fresh v2 copy.

    The source database is never modified. Caller must stop writers and switch
    the data pointer manually after reviewing the target.
    """
    with closing(connect(Path(source), version=1)) as db:
        verify_version(db, 1)
    if not Path(target).is_absolute():
        raise StoreError('invalid_target')
    snapshot_dir = Path(backup_dir) / 'v1'
    if snapshot_dir.exists():
        raise FileExistsError('backup_exists')
    _copy(Path(source), snapshot_dir, 1)
    if Path(target).exists() or Path(target).is_symlink():
        raise FileExistsError('target_exists')
    with TemporaryDirectory(dir=Path(target).parent) as scratch:
        stage = Path(scratch) / 'stage'
        _copy(snapshot_dir, stage, 1)
        with closing(_open(stage / DB, 'rw', 1.0)) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                for statement in V2_DDL:
                    db.execute(statement)
                db.execute('PRAGMA user_version=2')
                verify_version(db, 2)
                db.execute('COMMIT')
            except BaseException:
                if db.in_transaction:
                    db.execute('ROLLBACK')
                raise
        stage.rename(Path(target))


def _upgrade_feed_copy(db):
    from .feed_schema import apply_v3, inventory
    before = inventory(db, 2)
    apply_v3(db)
    after = inventory(db, 3)
    if any(after[k] != v for k, v in before.items()) or any(
            count for key, (count, _) in after.items() if key not in before):
        raise ValueError('migration_mismatch')


def _canonical_private_dir(path, *, must_exist):
    path = Path(path)
    if not path.is_absolute() or path.resolve() != path:
        raise StoreError('invalid_target')
    if must_exist:
        _check_root_path(path)
    else:
        parent = path.parent
        if not parent.is_absolute() or parent.resolve() != parent:
            raise StoreError('invalid_target')
        _check_root_path(parent)
    return path


def _overlapping(a, b):
    return a == b or a in b.parents or b in a.parents


def _preflight_upgrade(source, backup_dir, target, old):
    """Validate all paths and the source before creating any output."""
    source = _canonical_private_dir(source, must_exist=True)
    backup_dir = _canonical_private_dir(backup_dir, must_exist=False)
    target = _canonical_private_dir(target, must_exist=False)
    for first, second, code in (
            (source, backup_dir, 'overlapping_paths'),
            (source, target, 'overlapping_paths'),
            (backup_dir, target, 'overlapping_paths')):
        if _overlapping(first, second):
            raise StoreError(code)
    for path in (backup_dir, target):
        if path.exists() or path.is_symlink():
            if path == target:
                raise FileExistsError('target_exists')
            raise FileExistsError('backup_exists')
    from .store import _db_path
    path = _db_path(source)
    with closing(_open(path, 'ro', 1.0)) as db:
        verify_version(db, old)
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise StoreError('integrity_check_failed')
        if db.execute('PRAGMA foreign_key_check').fetchone():
            raise StoreError('foreign_key_check_failed')
    return source, backup_dir, target


def upgrade_copy(source, backup_dir, target, *, old, new, migrate):
    source, backup_dir, target = _preflight_upgrade(source, backup_dir, target, old)
    _copy(source, backup_dir, old)
    if target.exists() or target.is_symlink():
        raise FileExistsError('target_exists')
    with TemporaryDirectory(dir=target.parent) as scratch:
        stage = Path(scratch) / 'stage'
        _copy(backup_dir, stage, old)
        with closing(_open(stage / DB, 'rw', 1.0)) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                verify_version(db, old)
                migrate(db)
                verify_version(db, new)
                if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                    raise StoreError('integrity_check_failed')
                if db.execute('PRAGMA foreign_key_check').fetchone():
                    raise StoreError('foreign_key_check_failed')
                db.execute('COMMIT')
            except BaseException:
                if db.in_transaction:
                    db.execute('ROLLBACK')
                raise
        with closing(connect(stage, version=new)) as db:
            pass
        stage.rename(target)


def _check_root_path(path):
    from .store import _check_root
    _check_root(path)


def upgrade_jobs(source, backup_dir, target):
    return upgrade_copy(source, backup_dir, target, old=2, new=3, migrate=_upgrade_feed_copy)


def _upgrade_commands_copy(db):
    from .feed_v4 import apply_v4
    from .feed_schema import inventory
    prior = inventory(db, 3)
    apply_v4(db)
    after = inventory(db, 4)
    if inventory(db, 3) != prior or any(after[t][0] for t in ('feed_receipt', 'feed_intent')):
        raise ValueError('migration_mismatch')


def upgrade_feed_commands(source, backup_dir, target):
    return upgrade_copy(source, backup_dir, target, old=3, new=4, migrate=_upgrade_commands_copy)


def _upgrade_research_copy(db):
    from .research_schema import RS_TABLES, apply_v5
    from .feed_schema import inventory
    before = inventory(db, 4)
    apply_v5(db)
    after = inventory(db, 5)
    if inventory(db, 4) != before:
        raise ValueError('migration_mismatch')
    if any(after[t][0] for t in RS_TABLES):
        raise ValueError('migration_mismatch')


def upgrade_research(source, backup_dir, target):
    return upgrade_copy(source, backup_dir, target, old=4, new=5, migrate=_upgrade_research_copy)
