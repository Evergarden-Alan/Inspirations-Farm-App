import sqlite3
from contextlib import closing
from .store import connect, StoreError, VERSION

def readiness(root):
    try:
        with closing(connect(root, timeout=0.15)) as db:
            version=db.execute('PRAGMA user_version').fetchone()[0]
            if version != VERSION:
                raise StoreError('schema_not_ready')
        return 200, {'status':'ready','schema':version}
    except (StoreError,sqlite3.Error,OSError):
        return 503, {'status':'unavailable'}
