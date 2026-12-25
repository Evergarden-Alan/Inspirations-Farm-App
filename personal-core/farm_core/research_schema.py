"""Candidate v5 research tables (A2, appended to v4; never auto-upgraded)."""

V5 = (
    "CREATE TABLE rs_work(wid TEXT PRIMARY KEY NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('paper','news')),created TEXT NOT NULL)",
    "CREATE TABLE rs_key(ns TEXT NOT NULL CHECK(ns IN ('doi','arxiv','pmid','news','source')),value TEXT NOT NULL,wid TEXT NOT NULL REFERENCES rs_work,PRIMARY KEY(ns,value))",
    "CREATE INDEX rs_keys_by_work ON rs_key(wid)",
    "CREATE TABLE rs_run(rid TEXT PRIMARY KEY NOT NULL,source TEXT NOT NULL,scope TEXT NOT NULL,started TEXT NOT NULL,ended TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('ok','partial','failed')),watermark TEXT,digest TEXT NOT NULL,report_json TEXT NOT NULL,CHECK(status='ok' OR watermark IS NULL))",
    "CREATE INDEX rs_window ON rs_run(source,scope,started,rid)",
    "CREATE TABLE rs_version(vid TEXT PRIMARY KEY NOT NULL,wid TEXT NOT NULL REFERENCES rs_work,edition TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),level TEXT NOT NULL CHECK(level IN ('citation','abstract','full')),status TEXT NOT NULL CHECK(status IN ('active','check','withdrawn')),payload_json TEXT NOT NULL,digest TEXT NOT NULL,UNIQUE(wid,edition,revision),UNIQUE(wid,vid))",
    "CREATE TABLE rs_seen(rid TEXT NOT NULL REFERENCES rs_run,vid TEXT NOT NULL REFERENCES rs_version,PRIMARY KEY(rid,vid))",
    "CREATE TABLE rs_relation(src TEXT NOT NULL REFERENCES rs_version,dst TEXT NOT NULL REFERENCES rs_version,kind TEXT NOT NULL CHECK(kind IN ('preprintOf','reports','corrects','candidate')),basis TEXT NOT NULL,PRIMARY KEY(src,dst,kind),CHECK(src<>dst))",
    "CREATE TABLE rs_object(oid TEXT PRIMARY KEY NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('topic','question')),label TEXT NOT NULL,rev INTEGER NOT NULL CHECK(rev>0))",
    "CREATE TABLE rs_pref(rev INTEGER PRIMARY KEY CHECK(rev>0),config_json TEXT NOT NULL,created TEXT NOT NULL)",
    "CREATE TABLE rs_issue(iid TEXT PRIMARY KEY NOT NULL,day TEXT NOT NULL,seq INTEGER NOT NULL CHECK(seq>0),pref_rev INTEGER REFERENCES rs_pref,created TEXT NOT NULL,manifest_json TEXT NOT NULL,UNIQUE(day,seq))",
    "CREATE TABLE rs_card(iid TEXT NOT NULL REFERENCES rs_issue,wid TEXT NOT NULL,vid TEXT NOT NULL,pos INTEGER NOT NULL CHECK(pos>=0),reason TEXT NOT NULL CHECK(reason IN ('direct','bridge','explore')),mode TEXT NOT NULL CHECK(mode IN ('deep','light','news')),guide_json TEXT NOT NULL,PRIMARY KEY(iid,wid),UNIQUE(iid,pos),FOREIGN KEY(wid,vid) REFERENCES rs_version(wid,vid))",
    "CREATE TABLE rs_library(wid TEXT PRIMARY KEY NOT NULL REFERENCES rs_work,rev INTEGER NOT NULL CHECK(rev>0),saved INTEGER NOT NULL CHECK(saved IN (0,1)),later INTEGER NOT NULL CHECK(later IN (0,1)),mode TEXT CHECK(mode IN ('deep','light')))",
    "CREATE TABLE rs_read(vid TEXT PRIMARY KEY NOT NULL REFERENCES rs_version,stage INTEGER NOT NULL CHECK(stage BETWEEN 0 AND 6),light_done INTEGER NOT NULL CHECK(light_done IN (0,1)),original INTEGER NOT NULL CHECK(original IN (0,1)),finished INTEGER NOT NULL CHECK(finished IN (0,1)),notes_json TEXT NOT NULL,updated TEXT NOT NULL,CHECK(finished=0 OR (original=1 AND stage=6)))",
    "CREATE TABLE rs_link(vid TEXT NOT NULL REFERENCES rs_version,oid TEXT NOT NULL REFERENCES rs_object,PRIMARY KEY(vid,oid))",
    "CREATE INDEX rs_by_topic ON rs_link(oid,vid)",
    "CREATE TABLE rs_receipt(seq INTEGER PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,digest TEXT NOT NULL,target TEXT NOT NULL,rev INTEGER NOT NULL CHECK(rev>0),result_json TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(target,rev))",
    "CREATE TABLE rs_outbox(iid TEXT NOT NULL REFERENCES rs_issue,channel TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('ready','sending','sent','failed','unknown')),attempt INTEGER NOT NULL CHECK(attempt>=0),remote_ref TEXT,PRIMARY KEY(iid,channel))",
)

RS_TABLES = ('rs_work', 'rs_key', 'rs_run', 'rs_version', 'rs_seen', 'rs_relation',
             'rs_object', 'rs_pref', 'rs_issue', 'rs_card', 'rs_library', 'rs_read',
             'rs_link', 'rs_receipt', 'rs_outbox')

RS_ORDER = {'rs_work': 'wid', 'rs_key': 'ns,value', 'rs_run': 'rid', 'rs_version': 'vid',
            'rs_seen': 'rid,vid', 'rs_relation': 'src,dst,kind', 'rs_object': 'oid',
            'rs_pref': 'rev', 'rs_issue': 'iid', 'rs_card': 'iid,wid', 'rs_library': 'wid',
            'rs_read': 'vid', 'rs_link': 'vid,oid', 'rs_receipt': 'seq', 'rs_outbox': 'iid,channel'}


def apply_v5(db):
    if not db.in_transaction or db.execute('PRAGMA user_version').fetchone() != (4,):
        raise ValueError('expected_v4_copy')
    for statement in V5:
        db.execute(statement)
    db.execute('PRAGMA user_version=5')
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise ValueError('foreign_key_check_failed')
