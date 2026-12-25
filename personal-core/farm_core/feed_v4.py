V4 = (
    '''CREATE TABLE feed_receipt (
        seq INTEGER PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE,
        request_digest TEXT NOT NULL, item_id INTEGER NOT NULL REFERENCES feed_item(item_id),
        applied_rev INTEGER NOT NULL CHECK(applied_rev>0),
        result TEXT NOT NULL, applied_at_utc TEXT NOT NULL,
        UNIQUE(item_id,applied_rev))''',
    '''CREATE TABLE feed_intent (
        item_id INTEGER PRIMARY KEY REFERENCES feed_user(item_id),
        intent TEXT NOT NULL CHECK(intent IN ('interested','investigate','intend_apply','not_now')))''',
    'CREATE INDEX feed_day ON feed_run(source,report_day,seq)',
    'CREATE INDEX positions_by_item ON position(item_id,position_id)',
)


def apply_v4(db):
    if not db.in_transaction or db.execute('PRAGMA user_version').fetchone() != (3,):
        raise ValueError('expected_v3_copy')
    for sql in V4:
        db.execute(sql)
    db.execute('PRAGMA user_version=4')
