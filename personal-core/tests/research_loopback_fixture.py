"""Run one isolated synthetic research Core for cross-layer loopback tests.

Usage: python3 -B tests/research_loopback_fixture.py ROOT READ_TOKEN WRITE_TOKEN [--existing]
Prints ONLY the bound 127.0.0.1 port as its first stdout line. Synthetic data only.
"""
import sys
from datetime import datetime, timezone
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
from service.research_app import make_research_app

FIX = ROOT_DIR / 'tests' / 'fixtures' / 'research'
NOW = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)


class Quiet(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass


def seed(root):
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
        batch = prepare_run(source, 'scope-1',
                            [{'candidates': items, 'failed': False, 'issues': (), 'next_hint': None}],
                            {'from': '2026-12-20', 'to': '2026-12-25'}, str(uuid4()), lambda: NOW)
        ingest(root, batch)
    issue = build_issue(root, NOW, str(uuid4()))
    publish(root, issue)


def main():
    root = Path(sys.argv[1]).resolve()
    read_token = sys.argv[2]
    write_token = sys.argv[3]
    if '--existing' not in sys.argv[4:]:
        seed(root)

    def authorize(env):
        auth = env.get('HTTP_AUTHORIZATION')
        if auth == f'Bearer {read_token}':
            return {'research:read'}
        if auth == f'Bearer {write_token}':
            return {'research:read', 'research:write'}
        return None

    app = make_research_app(root, authorize, lambda: NOW)
    server = make_server('127.0.0.1', 0, app, handler_class=Quiet)
    print(server.server_port, flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
