from contextlib import closing, contextmanager
from .store import connect

@contextmanager
def write(root, *, timeout=1.0):
    with closing(connect(root, writable=True, timeout=timeout)) as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            yield db
            db.execute('COMMIT')
        except BaseException:
            if db.in_transaction:
                db.execute('ROLLBACK')
            raise
