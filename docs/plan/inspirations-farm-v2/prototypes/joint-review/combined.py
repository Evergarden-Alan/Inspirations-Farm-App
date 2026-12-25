"""Temporary shared v5 host for the review. Synthetic data only, no production config."""
import runpy
import tempfile
from pathlib import Path
from wsgiref.simple_server import make_server, WSGIRequestHandler

# Reuse the repo's synthetic feed seed and its test-only import roots.
feed = runpy.run_path('tests/support/discover-core-host.py')
from service.schedule_app import make_schedule_app
from service.research_app import make_research_app
import research_loopback_fixture as rs


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


def auth(env):
    return {
        'Bearer read': {'today.read', 'schedule.read'},
        'Bearer write': {'schedule.write', 'schedule.read'},
        'Bearer test-fr': {'feed.read'},
        'Bearer test-fw': {'feed.read', 'feed.write'},
        'Bearer e2e-research-read': {'research:read'},
        'Bearer e2e-research-write': {'research:read', 'research:write'},
    }.get(env.get('HTTP_AUTHORIZATION'))


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp) / 'core'
    feed['seed'](root)
    rs.seed(root)
    schedule = make_schedule_app(root, auth)
    positions = feed['make_feed_app'](root, auth, feed['now'])
    research = make_research_app(root, auth, lambda: rs.NOW)

    def app(env, start):
        path = env['PATH_INFO']
        if path.startswith('/v1/feed'):
            return positions(env, start)
        if path.startswith('/v1/research'):
            return research(env, start)
        return schedule(env, start)

    with make_server('127.0.0.1', 3111, app, handler_class=Quiet) as server:
        server.serve_forever()
