"""Isolated loopback research Core host for E7 browser tests.

Synthetic temporary v5 store only. Test-only control routes are /__test/* and are
not part of the product WSGI app. Port is read from argv[2] so Playwright can
restart the host on a new port after backup/restore.
"""
import json
import os
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4
from wsgiref.simple_server import WSGIRequestHandler, make_server

CORE_ROOT = Path(__file__).resolve().parents[3] / 'personal-core'
sys.path.insert(0, str(CORE_ROOT))
sys.path.insert(0, str(CORE_ROOT / 'tests'))

from farm_core.store import connect, initialize  # noqa: E402
from farm_core.snapshot import backup, restore  # noqa: E402
from farm_core.unit_of_work import write  # noqa: E402
from research.batch import prepare_run  # noqa: E402
from research.commands import apply as apply_command, parse_command  # noqa: E402
from research.issue import build_issue, publish  # noqa: E402
from research.repository import ingest  # noqa: E402
from research.sources import atom, crossref, rss  # noqa: E402
from research.types import Candidate, payload_json  # noqa: E402
from service.research_app import make_research_app  # noqa: E402

FIX = CORE_ROOT / 'tests' / 'fixtures' / 'research'
NOW = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)
STATE = {'write_off': False, 'unavailable': False, 'clock_day': 0}
ROOT = None
RESEARCH = None


def _batch(source, items, at=None):
    at = at or NOW
    return prepare_run(source, 'scope-1',
                       [{'candidates': items, 'failed': False, 'issues': (), 'next_hint': None}],
                       {'from': '2026-12-20', 'to': at.astimezone(timezone.utc).date().isoformat()},
                       str(uuid4()), lambda: at)


def seed(root):
    root = Path(root)
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(mode=0o700)
    initialize(root)
    STATE['clock_day'] = 0
    ax = atom.parse((FIX / 'arxiv.xml').read_bytes())[0]
    cr = crossref.parse((FIX / 'crossref.json').read_bytes())[0]
    rss_items = rss.parse((FIX / 'mit.xml').read_bytes())[0]
    ax0 = ax[0]
    v1 = Candidate(source=ax0.source, keys=ax0.keys, edition='arxiv:2612.00001v1',
                   payload=payload_json(ax0), relations=ax0.relations, level=ax0.level)
    for source, items in (('arxiv', [v1, ax0, ax[1]]), ('crossref', [cr[0]]),
                          ('mit-news', [rss_items[0], rss_items[1]])):
        ingest(root, _batch(source, items))
    issue = build_issue(root, NOW, str(uuid4()))
    publish(root, issue)
    # A saved citation-only work without recommendation, for saved/why-null flows.
    ingest(root, _batch('arxiv', [ax[2]]))
    with write(root) as db:
        wid = db.execute(
            "SELECT w.wid FROM rs_work w JOIN rs_key k ON k.wid=w.wid WHERE k.ns='arxiv' AND k.value='2612.00003'"
        ).fetchone()[0]
        apply_command(db, parse_command({
            'operationId': '00000000-0000-4000-8000-0000000c0001',
            'target': f'work:{wid}', 'expectedRevision': 0, 'action': 'setFlags',
            'payload': {'saved': True, 'later': False}}), NOW)
    # One question object for link tests.
    with write(root) as db:
        apply_command(db, parse_command({
            'operationId': '00000000-0000-4000-8000-0000000c0002',
            'target': 'object:00000000-0000-4000-8000-0000000000a1', 'expectedRevision': 0,
            'action': 'createObject', 'payload': {'kind': 'question', 'label': '怎样判断能否举一反三？'}}), NOW)


def authorize(env):
    auth = env.get('HTTP_AUTHORIZATION')
    read_token = os.environ.get('FARM_RESEARCH_READ_TOKEN', 'e2e-research-read')
    write_token = os.environ.get('FARM_RESEARCH_WRITE_TOKEN', 'e2e-research-write')
    if STATE['unavailable']:
        return None
    if auth == f'Bearer {read_token}':
        return {'research:read'}
    if auth == f'Bearer {write_token}' and not STATE['write_off']:
        return {'research:read', 'research:write'}
    if auth == f'Bearer {write_token}' and STATE['write_off']:
        return {'research:read'}
    return None


class Quiet(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass


def main():
    global ROOT, RESEARCH
    ROOT = Path(sys.argv[1]).resolve()
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 0
    backup_root = ROOT.parent
    fresh = '--existing' not in sys.argv[3:]
    if fresh:
        seed(ROOT)
    RESEARCH = make_research_app(ROOT, authorize, lambda: NOW + timedelta(days=STATE['clock_day']))

    def write_json(data):
        return json.dumps(data, ensure_ascii=False).encode('utf-8')

    def app(env, start_response):
        global ROOT, RESEARCH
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
            STATE.update(write_off=False, unavailable=False, clock_day=0)
            seed(ROOT)
            return reply(200, {'ok': True})
        if path == '/__test/write-off' and method == 'POST':
            STATE['write_off'] = True
            return reply(200, {'ok': True})
        if path == '/__test/write-on' and method == 'POST':
            STATE['write_off'] = False
            return reply(200, {'ok': True})
        if path == '/__test/unavailable' and method == 'POST':
            STATE['unavailable'] = True
            return reply(200, {'ok': True})
        if path == '/__test/available' and method == 'POST':
            STATE['unavailable'] = False
            return reply(200, {'ok': True})
        if path == '/__test/failed-day' and method == 'POST':
            day_at = NOW + timedelta(days=1)
            failed = prepare_run('arxiv', 'scope-1',
                                 [{'candidates': [], 'failed': True, 'issues': (), 'next_hint': None}],
                                 {'from': '2026-12-20', 'to': '2026-12-26'},
                                 str(uuid4()), lambda: day_at)
            ingest(ROOT, failed)
            STATE['clock_day'] = 1
            return reply(200, {'ok': True})
        if path == '/__test/retract' and method == 'POST':
            raw = (FIX / 'crossref.json').read_bytes().replace(b'"correction"', b'"retraction"')
            notice = crossref.parse(raw)[0][1]
            ingest(ROOT, _batch('crossref', [notice]))
            return reply(200, {'ok': True})
        if path == '/__test/backup' and method == 'POST':
            saved = backup_root / 'saved-research'
            if saved.exists():
                shutil.rmtree(saved)
            backup(ROOT, saved)
            return reply(200, {'ok': True})
        if path == '/__test/restore' and method == 'POST':
            saved = backup_root / 'saved-research'
            target = backup_root / 'restored-research'
            if target.exists():
                shutil.rmtree(target)
            restore(saved, target)
            ROOT = target
            RESEARCH = make_research_app(ROOT, authorize, lambda: NOW + timedelta(days=STATE['clock_day']))
            return reply(200, {'path': str(target)})
        if path.startswith('/__test/'):
            return reply(404, {'error': 'missing'})
        if STATE['unavailable']:
            return reply(503, {'error': 'unavailable'})
        return RESEARCH(env, start_response)

    from wsgiref.simple_server import make_server as _make
    server = _make('127.0.0.1', port, app, handler_class=Quiet)
    print('ready', flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
