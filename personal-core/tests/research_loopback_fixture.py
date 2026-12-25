"""Run one isolated synthetic research Core for cross-layer loopback tests.

Usage: python3 -B tests/research_loopback_fixture.py ROOT READ_TOKEN WRITE_TOKEN [--existing]
Prints ONLY the bound 127.0.0.1 port as its first stdout line. Synthetic data only.
"""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4
from wsgiref.simple_server import WSGIRequestHandler, make_server

ROOT_DIR = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT_DIR), str(ROOT_DIR / 'tests')]

from farm_core.store import initialize
from research.batch import prepare_run
from research.issue import build_issue, publish
from research.repository import ingest
from research.sources import atom, crossref, rss
from research.types import Candidate, payload_json
from research.commands import apply as apply_command, parse_command
from farm_core.unit_of_work import write
from service.research_app import make_research_app

FIX = ROOT_DIR / 'tests' / 'fixtures' / 'research'
NOW = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)
CLOCK = NOW


def _batch(source, items, at, *, failed=False):
    return prepare_run(source, 'scope-1',
                       [{'candidates': items, 'failed': failed, 'issues': (), 'next_hint': None}],
                       {'from': '2026-12-20', 'to': at.astimezone(timezone.utc).date().isoformat()},
                       str(uuid4()), lambda: at)


class Quiet(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass


def seed(root, scenario='normal'):
    global CLOCK
    root = Path(root)
    if not root.exists():
        root.mkdir(mode=0o700)
    initialize(root)
    ax = atom.parse((FIX / 'arxiv.xml').read_bytes())[0]
    cr = crossref.parse((FIX / 'crossref.json').read_bytes())[0]
    rss_items = rss.parse((FIX / 'mit.xml').read_bytes())[0]
    ax0 = ax[0]
    v1 = Candidate(source=ax0.source, keys=ax0.keys, edition='arxiv:2612.00001v1',
                   payload=payload_json(ax0), relations=ax0.relations, level=ax0.level)
    for source, items in (('arxiv', [v1, ax0, ax[1]]), ('crossref', [cr[0]]), ('mit-news', [rss_items[0], rss_items[1]])):
        ingest(root, _batch(source, items, NOW))
    issue = build_issue(root, NOW, str(uuid4()))
    publish(root, issue)
    if scenario == 'saved':
        # Non-card citation-only work AX[2] is saved without any recommendation.
        ingest(root, _batch('arxiv', [ax[2]], NOW))
        with write(root) as db:
            apply_command(db, parse_command({
                'operationId': '00000000-0000-4000-8000-0000000b0001',
                'target': 'work:' + db.execute(
                    "SELECT w.wid FROM rs_work w JOIN rs_key k ON k.wid=w.wid WHERE k.ns='arxiv' AND k.value='2612.00003'"
                ).fetchone()[0],
                'expectedRevision': 0, 'action': 'setFlags',
                'payload': {'saved': True, 'later': False}}), NOW)
    elif scenario == 'retracted':
        raw = (FIX / 'crossref.json').read_bytes().replace(b'"correction"', b'"retraction"')
        notice = crossref.parse(raw)[0][1]
        ingest(root, _batch('crossref', [notice], NOW))
    elif scenario == 'fallback':
        later = NOW + timedelta(days=1)
        ingest(root, _batch('arxiv', [], later, failed=True))
        CLOCK = later


def main():
    root = Path(sys.argv[1]).resolve()
    read_token = sys.argv[2]
    write_token = sys.argv[3]
    scenario = 'normal'
    for arg in sys.argv[4:]:
        if arg.startswith('--scenario='):
            scenario = arg.split('=', 1)[1]
    if '--existing' not in sys.argv[4:]:
        seed(root, scenario)

    def authorize(env):
        auth = env.get('HTTP_AUTHORIZATION')
        if auth == f'Bearer {read_token}':
            return {'research:read'}
        if auth == f'Bearer {write_token}':
            return {'research:read', 'research:write'}
        return None

    app = make_research_app(root, authorize, lambda: CLOCK)
    server = make_server('127.0.0.1', 0, app, handler_class=Quiet)
    print(server.server_port, flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
