"""Design rehearsal only. Run from repo root using python3 -B. Does not open a user DB."""
import json
import re
import sqlite3
import sys
from pathlib import Path

base = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(base.parents[2] / 'personal-core'))
from farm_core.store import APP, SCHEMAS, verify_version
from farm_core.feed_schema import inventory


def blocks(number, lang):
    text = next(base.glob(f'{number}-b2-*.md')).read_text()
    return re.findall(r'```' + lang + r'\n(.*?)\n```', text, re.S)


def fail(db, sql):
    try:
        db.execute(sql)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(sql)


def rehearse():
    # Execute only the reviewed, standalone snippets from document 33.
    scope = {}
    for body in blocks(33,'python')[1:]:
        exec(body, scope)
    choose, blend = scope['choose_mode'], scope['blend']
    a = dict(priority=2,mode='deep',paused=False,id='a')
    b = dict(a,mode='light',id='b')
    assert choose('paper',None,[b,a]) == ('deep','a')
    assert choose('paper',None,[a,dict(b,priority=3)]) == ('light','b')
    assert choose('paper','light',[a]) == ('light',None)
    assert choose('paper',None,[dict(a,paused=True)]) == ('light',None)
    assert choose('news','deep',[a]) == ('news',None)
    assert blend([['a','b'],['a'],['c']],[50,0,50],3)==[('a',0),('c',2),('b',0)]
    assert blend([[],['a'],['c']],[100,0,0],2)==[]
    assert blend([['a'],['a'],['a']],[34,33,33],3)==[('a',0)]
    assert json.loads(blocks(31,'json')[0])['action']=='checkpoint'
    sql = tuple(blocks(31,'sql')[0].splitlines())
    # Only register a temporary version in this interpreter, never alter Core files.
    version = max(SCHEMAS)+1
    SCHEMAS[version] = SCHEMAS[4]+sql
    db = sqlite3.connect(':memory:',isolation_level=None)
    replica = sqlite3.connect(':memory:')
    try:
        db.execute('PRAGMA foreign_keys=ON')
        for statement in SCHEMAS[4]: db.execute(statement)
        db.execute(f'PRAGMA application_id={APP}')
        db.execute('PRAGMA user_version=4')
        verify_version(db,4)
        before = inventory(db,4)
        db.execute('BEGIN IMMEDIATE')
        for statement in sql: db.execute(statement)
        db.execute(f'PRAGMA user_version={version}')
        verify_version(db,version)
        assert inventory(db,4)==before
        order = scope['RS_ORDER']
        assert {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'rs_*'")}==set(order)
        for tab,keys in order.items(): db.execute(f'SELECT * FROM {tab} ORDER BY {keys}')
        db.execute("INSERT INTO rs_work VALUES('w','paper','t'),('x','paper','t')")
        db.execute("INSERT INTO rs_version VALUES('v','w','ed',1,'abstract','active','{}','hash')")
        db.execute("INSERT INTO rs_issue VALUES('i','2026-12-25',1,NULL,'t','{}')")
        db.execute("INSERT INTO rs_card VALUES('i','w','v',0,'direct','deep','{}')")
        db.execute("INSERT INTO rs_read VALUES('v',3,1,0,0,'[]','t')")
        fail(db,"UPDATE rs_card SET wid='x'")
        fail(db,"UPDATE rs_read SET stage=7")
        fail(db,"UPDATE rs_read SET stage=6,finished=1")
        fail(db,"INSERT INTO rs_run VALUES('r','s','q','t','t','partial','new','hash','{}')")
        fail(db,"INSERT INTO rs_link VALUES('v','missing')")
        db.execute("INSERT INTO rs_outbox VALUES('i','demo','ready',0,NULL)")
        claim, finish=blocks(36,'sql')[0].strip().rstrip(';').split(';')
        assert db.execute(claim,('i','demo')).rowcount==1
        assert db.execute(claim,('i','demo')).rowcount==0
        assert db.execute(finish,('sent','ack','i','demo',0)).rowcount==0
        assert db.execute(finish,('sent','ack','i','demo',1)).rowcount==1
        db.execute('COMMIT')
        db.backup(replica)
        verify_version(replica,version)
        assert replica.execute('PRAGMA foreign_key_check').fetchall()==[]
        assert replica.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        assert inventory(replica,4)==before
        for tab,keys in order.items():
            q=f'SELECT * FROM {tab} ORDER BY {keys}'
            assert replica.execute(q).fetchall()==db.execute(q).fetchall()
        print('design only: 5 mode, 3 blend,',len(order),'tables, 5 rejects, 4 outbox assertions, memory copy OK')
    finally:
        del SCHEMAS[version]
        db.close(); replica.close()


if __name__=='__main__':
    rehearse()
