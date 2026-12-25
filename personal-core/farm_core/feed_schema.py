V3 = (
    """CREATE TABLE feed_run (
        run_id TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL CHECK(source='jobs-v1'),
        seq INTEGER NOT NULL CHECK(seq>0), report_day TEXT NOT NULL,
        digest TEXT NOT NULL, ledger_hash TEXT NOT NULL, report_hash TEXT,
        started_at TEXT, finished_at TEXT, imported_at TEXT NOT NULL,
        coverage_ok INTEGER, coverage_total INTEGER,
        status TEXT NOT NULL CHECK(status IN ('complete','partial','failed')),
        delivery_status TEXT NOT NULL CHECK(delivery_status IN ('unknown','sent','failed','skipped')),
        result TEXT NOT NULL, UNIQUE(source,seq),
        CHECK((coverage_ok IS NULL AND coverage_total IS NULL) OR
            (coverage_ok IS NOT NULL AND coverage_total IS NOT NULL AND coverage_total>0
             AND coverage_ok BETWEEN 0 AND coverage_total)))""",
    """CREATE TABLE feed_item (
        item_id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind='job'),
        source_key TEXT NOT NULL, source_url TEXT NOT NULL CHECK(source_key=source_url),
        first_seen_at TEXT, published_at TEXT, verified_at TEXT,
        revision INTEGER NOT NULL CHECK(revision>0), UNIQUE(kind,source_key),
        FOREIGN KEY(item_id,revision) REFERENCES feed_revision(item_id,revision)
            DEFERRABLE INITIALLY DEFERRED)""",
    """CREATE TABLE feed_revision (
        item_id INTEGER NOT NULL REFERENCES feed_item(item_id), revision INTEGER NOT NULL CHECK(revision>0),
        run_id TEXT NOT NULL REFERENCES feed_run(run_id), payload TEXT NOT NULL,
        PRIMARY KEY(item_id,revision), UNIQUE(item_id,run_id)) WITHOUT ROWID""",
    """CREATE TABLE feed_observation (
        run_id TEXT NOT NULL REFERENCES feed_run(run_id), item_id INTEGER NOT NULL,
        revision INTEGER NOT NULL, evidence TEXT, PRIMARY KEY(run_id,item_id),
        FOREIGN KEY(item_id,revision) REFERENCES feed_revision(item_id,revision)) WITHOUT ROWID""",
    """CREATE INDEX report_history ON feed_observation(item_id,revision)
        WHERE evidence IS NOT NULL""",
    """CREATE TABLE feed_issue (
        run_id TEXT NOT NULL REFERENCES feed_run(run_id), part TEXT NOT NULL CHECK(part IN ('ledger','digest')),
        line INTEGER NOT NULL CHECK(line>=0), code TEXT NOT NULL,
        PRIMARY KEY(run_id,part,line,code)) WITHOUT ROWID""",
    """CREATE TABLE feed_user (
        item_id INTEGER PRIMARY KEY REFERENCES feed_item(item_id), saved INTEGER NOT NULL CHECK(saved IN (0,1)),
        read_state TEXT NOT NULL CHECK(read_state IN ('unread','read','later')),
        revision INTEGER NOT NULL CHECK(revision>0), archive_ref TEXT)""",
    """CREATE TABLE position (
        position_id TEXT PRIMARY KEY NOT NULL, item_id INTEGER NOT NULL REFERENCES feed_item(item_id),
        source_position_key TEXT NOT NULL, UNIQUE(item_id,source_position_key))""",
    """CREATE TABLE application_ref (
        application_id TEXT PRIMARY KEY NOT NULL, position_id TEXT NOT NULL REFERENCES position(position_id),
        note_ref TEXT NOT NULL UNIQUE, indexed_revision TEXT NOT NULL)""",
)


def apply_v3(db):
    # 仅供已验证的 v2 隔离副本调用；外层负责校验完整结构与提交。
    if not db.in_transaction or db.execute('PRAGMA user_version').fetchone() != (2,):
        raise ValueError('expected_v2_transaction')
    for sql in V3:
        db.execute(sql)
    db.execute('PRAGMA user_version=3')
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise ValueError('foreign_key_check_failed')


# 调用方在同一读快照中比较；不打印表内容或摘要。
ORDER = {'core_meta': 'key', 'schedule_state': 'singleton',
         'schedule_rule': 'rule_id,version', 'schedule_exception': 'rule_id,local_day,slot_id',
         'schedule_receipt': 'operation_id', 'feed_run': 'run_id', 'feed_item': 'item_id',
         'feed_revision': 'item_id,revision', 'feed_observation': 'run_id,item_id',
         'feed_issue': 'run_id,part,line,code', 'feed_user': 'item_id',
         'position': 'position_id', 'application_ref': 'application_id'}


def inventory(db, version):
    from hashlib import sha256
    import json
    if version not in (2, 3, 4, 5):
        raise ValueError('unsupported_inventory')
    order_map = dict(ORDER)
    if version >= 4:
        order_map['feed_receipt'] = 'seq'
        order_map['feed_intent'] = 'item_id'
    if version == 5:
        order_map.update(research_order())
    result = {}
    for table, order in order_map.items():
        if version == 2 and table != 'core_meta' and not table.startswith('schedule_'):
            continue
        if version in (2, 3) and table in ('feed_receipt', 'feed_intent'):
            continue
        h, count = sha256(), 0
        for row in db.execute(f'SELECT * FROM {table} ORDER BY {order}'):
            h.update(json.dumps(tuple(row), separators=(',', ':'), allow_nan=False).encode()+b'\n')
            count += 1
        result[table] = count, h.digest()
    return result


def research_order():
    from .research_schema import RS_ORDER
    return RS_ORDER
