"""Isolated loopback Core host serving feed, research and schedule domains together.

Synthetic temporary v5 only; no remote data, no production config. Used by the
combined browser suite (jobs + research + fixed schedule enabled simultaneously).
"""
import runpy
import tempfile
from pathlib import Path
from wsgiref.simple_server import WSGIRequestHandler, make_server

BASE = Path(__file__).resolve().parent
feed = runpy.run_path(str(BASE / "discover-core-host.py"))
from service.schedule_app import make_schedule_app  # noqa: E402
from service.research_app import make_research_app  # noqa: E402
import research_loopback_fixture as rs  # noqa: E402


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


def authorize(env):
    return {
        "Bearer read": {"today.read", "schedule.read"},
        "Bearer write": {"schedule.write", "schedule.read"},
        "Bearer test-fr": {"feed.read"},
        "Bearer test-fw": {"feed.read", "feed.write"},
        "Bearer e2e-research-read": {"research:read"},
        "Bearer e2e-research-write": {"research:read", "research:write"},
    }.get(env.get("HTTP_AUTHORIZATION"))


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "core"
        feed["seed"](root)
        rs.seed(root)
        schedule = make_schedule_app(root, authorize)
        positions = feed["make_feed_app"](root, authorize, feed["now"])
        research = make_research_app(root, authorize, lambda: rs.NOW)

        def app(env, start):
            path = env["PATH_INFO"]
            if path.startswith("/v1/feed"):
                return positions(env, start)
            if path.startswith("/v1/research"):
                return research(env, start)
            return schedule(env, start)

        with make_server("127.0.0.1", 3131, app, handler_class=Quiet) as server:
            print("ready", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    main()
