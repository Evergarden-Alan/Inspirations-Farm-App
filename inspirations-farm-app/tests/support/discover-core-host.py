"""Isolated loopback Core host for B1c enabled-mode E2E.

Uses only temporary directories and synthetic data. Test-only control routes
are prefixed /__test/ and are never part of the product WSGI app.
"""
import json
import os
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from wsgiref.simple_server import WSGIRequestHandler, make_server

CORE_ROOT = Path(__file__).resolve().parents[3] / 'personal-core'
sys.path.insert(0, str(CORE_ROOT))
sys.path.insert(0, str(CORE_ROOT / 'tests'))

from farm_core.store import APP, DB, SCHEMAS, initialize  # noqa: E402
from farm_core.unit_of_work import write  # noqa: E402
from feed.repository import ingest  # noqa: E402
from feed.batch import Seal, prepare, sha  # noqa: E402
from service.feed_app import make_feed_app  # noqa: E402

TZ = ZoneInfo('Asia/Shanghai')
STATE = {'down': False, 'day_offset': 0, 'write_off': False}


def now():
    return datetime.now(timezone.utc) + timedelta(days=STATE['day_offset'])


def today():
    return now().astimezone(TZ).date().isoformat()


def day_shift(days):
    return (now().astimezone(TZ).date() + timedelta(days=days)).isoformat()


def make_report(day, blocks):
    lines = [f'科研助理日报 {day} 新增 {len(blocks)} 条']
    for index, (url, city, requirement) in enumerate(blocks, 1):
        lines += [f'{index}. 示例公告', f'城市：{city}', f'关键要求：{requirement}', f'来源：{url}']
    return ('\n'.join(lines) + '\n').encode()


def make_batch(seq, items, digest, ok, total, day=None, delivery='unknown'):
    raw = json.dumps({'items': items}, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
    seal = Seal(f'job-{seq}', seq, day or today(), ok, total, delivery, sha(raw), sha(digest) if digest is not None else None)
    return seal, raw, digest


def seed(root):
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(mode=0o700)
    initialize(root)
    day = today()
    base = 'https://example.invalid/ad/'
    items = [
        dict(url=base + '1', title='视觉认知实验助理', org='甲大学', first_seen=day, deadline=day_shift(3)),
        dict(url=base + '2', title='脑机接口研究助理', org='乙研究院', first_seen=day_shift(-1), deadline=day_shift(30)),
        dict(url=base + '3', title='远程数据标注助理', org='丙中心', first_seen=day, deadline='长期'),
        dict(url=base + '4', title='发展心理学研究助理', org='丁实验室', first_seen=day_shift(-1), deadline='长期'),
        dict(url=base + '5', title='教育测量项目助理', org='戊学院', first_seen=day_shift(-1), deadline='长期'),
        dict(url='https://user:pass@example.invalid/ad/bad', title='异常来源链接助理', org='己中心', first_seen=day_shift(-1), deadline='长期'),
    ]
    extras = [
        dict(url=base + f'bulk-{i}', title=f'批量公告 {i:02d}', org=f'机构-{i % 4}', first_seen=day_shift(-2), deadline='长期')
        for i in range(1, 20)
    ]
    all_rows = extras + items
    report = make_report(day, [
        (base + '1', '北京', '认知实验 Python'),
        (base + '2', '上海', '脑机接口数据分析'),
        (base + '3', '北京', '数据标注'),
    ])
    ingest(root, *make_batch(1, all_rows, report, 3, 3))
    revised = [dict(row, deadline=day_shift(14)) if row['url'] == base + '2' else row for row in all_rows]
    report2 = make_report(day, [(base + '2', '上海', '脑机接口数据分析')])
    ingest(root, *make_batch(2, revised, report2, 1, 1))
    # Existing confirmed position with an indexed application reference for D05.
    with write(root) as db:
        item2 = db.execute('SELECT item_id FROM feed_item WHERE source_key=?', (base + '2',)).fetchone()[0]
        db.execute("INSERT INTO position VALUES('existing-pos-2',?,'manual:已有职位')", (item2,))
        db.execute("INSERT INTO application_ref VALUES('app-ref-2','existing-pos-2','Existing.md','v1')")


def authorize(env):
    auth = env.get('HTTP_AUTHORIZATION')
    read_token = os.environ['FARM_FEED_READ_TOKEN']
    write_token = os.environ['FARM_FEED_WRITE_TOKEN']
    if auth == f'Bearer {read_token}':
        return {'feed.read'}
    if auth == f'Bearer {write_token}' and not STATE['write_off']:
        return {'feed.read', 'feed.write'}
    if auth == f'Bearer {write_token}' and STATE['write_off']:
        return {'feed.read'}
    return None


class Quiet(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass


def main():
    root = Path(sys.argv[1]).resolve()
    port = int(sys.argv[2])
    seed(root)
    feed = make_feed_app(root, authorize, now)
    write_json = lambda data: json.dumps(data, ensure_ascii=False).encode()

    def app(env, start_response):
        path = env.get('PATH_INFO', '')
        method = env.get('REQUEST_METHOD', 'GET')

        def reply(status, data=b''):
            raw = data if isinstance(data, bytes) else write_json(data)
            start_response(f'{status} OK' if status == 200 else f'{status} ERR', [
                ('Content-Type', 'application/json; charset=utf-8'),
                ('Cache-Control', 'private, no-store'),
                ('Content-Length', str(len(raw))),
            ])
            return [raw]

        if path == '/__test/reset' and method == 'POST':
            seed(root)
            STATE.update(down=False, day_offset=0, write_off=False)
            return reply(200, {'ok': True})
        if path == '/__test/down' and method == 'POST':
            STATE['down'] = True
            return reply(200, {'ok': True})
        if path == '/__test/up' and method == 'POST':
            STATE['down'] = False
            return reply(200, {'ok': True})
        if path == '/__test/write-off' and method == 'POST':
            STATE['write_off'] = True
            return reply(200, {'ok': True})
        if path == '/__test/write-on' and method == 'POST':
            STATE['write_off'] = False
            return reply(200, {'ok': True})
        if path == '/__test/day-offset' and method == 'POST':
            length = int(env.get('CONTENT_LENGTH') or 0)
            body = json.loads(env['wsgi.input'].read(length) or b'{}')
            STATE['day_offset'] = int(body.get('days', 0))
            return reply(200, {'ok': True})
        if path == '/__test/fail' and method == 'POST':
            seq = next_seq(root)
            ingest(root, *make_batch(seq, all_current_rows(root), None, 0, 3))
            return reply(200, {'ok': True})
        if path == '/__test/partial' and method == 'POST':
            seq = next_seq(root)
            rows = all_current_rows(root)
            ingest(root, *make_batch(seq, rows, make_report(today(), [('https://example.invalid/ad/1', '北京', '认知实验 Python')]), 1, 2))
            return reply(200, {'ok': True})
        if path == '/__test/delivery-failed' and method == 'POST':
            seq = next_seq(root)
            rows = all_current_rows(root)
            base = 'https://example.invalid/ad/'
            report = make_report(today(), [
                (base + '1', '北京', '认知实验 Python'),
                (base + '2', '上海', '脑机接口数据分析'),
                (base + '3', '北京', '数据标注'),
            ])
            ingest(root, *make_batch(seq, rows, report, 3, 3, delivery='failed'))
            return reply(200, {'ok': True})
        if path == '/__test/state' and method == 'GET':
            return reply(200, {'down': STATE['down'], 'day': today(), 'day_offset': STATE['day_offset']})
        if path.startswith('/__test/'):
            return reply(404, {'error': 'missing'})
        if STATE['down'] and path != '/live':
            return reply(503, {'error': 'unavailable'})
        return feed(env, start_response)

    server = make_server('127.0.0.1', port, app, handler_class=Quiet)
    print('ready', flush=True)
    server.serve_forever()


def next_seq(root):
    from contextlib import closing
    from farm_core.store import connect
    with closing(connect(root)) as db:
        return db.execute("SELECT coalesce(max(seq),0) FROM feed_run WHERE source='jobs-v1'").fetchone()[0] + 1


def all_current_rows(root):
    from contextlib import closing
    from farm_core.store import connect
    with closing(connect(root)) as db:
        rows = []
        for item_id, payload in db.execute('''SELECT i.item_id,r.payload FROM feed_item i
            JOIN feed_revision r USING(item_id,revision) ORDER BY i.item_id'''):
            doc = json.loads(payload)
            rows.append(dict(
                url=doc['sourceUrl'],
                title=doc['title'],
                org=doc['org'],
                first_seen=doc['firstSeenDate'],
                deadline=doc['deadlineRaw'],
            ))
        return rows


if __name__ == '__main__':
    main()
