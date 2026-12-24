from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from .snapshot import _copy
from .store import APP, DB, SCHEMAS, StoreError, VERSION, _open, connect, verify_version

V2_DDL = SCHEMAS[2][len(SCHEMAS[1]):]

def upgrade(source, backup_dir: Path, target: Path):
    """Explicit maintenance path: v1 source -> verified backup -> fresh v2 copy.

    The source database is never modified. Caller must stop writers and switch
    the data pointer manually after reviewing the target.
    """
    with closing(connect(Path(source), version=1)) as db:
        verify_version(db, 1)
    if not Path(target).is_absolute():
        raise StoreError('invalid_target')
    with closing(sqlite3.connect(Path(source) / DB)) as db:
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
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
