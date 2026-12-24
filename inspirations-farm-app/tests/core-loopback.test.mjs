import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTodayExtras } from "../src/lib/today-extras-handler.ts";

const target = "2026-12-24";

function makeRequest(signal) {
  return {
    nextUrl: new URL(`http://localhost/api/today/extras?date=${target}`),
    signal: signal ?? new AbortController().signal,
    cookies: { get: () => undefined },
    headers: new Headers(),
  };
}

function startCore() {
  const dir = mkdtempSync(join(tmpdir(), "farm-k4-"));
  const token = `Bearer test-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const script = `
import json, os, secrets, sys
from pathlib import Path
from threading import Thread
from wsgiref.simple_server import make_server, WSGIRequestHandler
sys.path.insert(0, ${JSON.stringify(join(process.cwd(), "..", "personal-core"))})
from farm_core.store import initialize
from service.today_app import make_app

class Quiet(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass

root = Path(sys.argv[1]).resolve()
initialize(root)
token = sys.argv[2]
def read(day):
    return {
        "date": day,
        "revision": "s9",
        "coverage": "complete",
        "slots": [{
            "ruleId": "demo",
            "slotId": "overnight",
            "localStartDate": day,
            "title": "跨日整理",
            "startsAt": day + "T03:50:00+08:00",
            "endsAt": day + "T04:10:00+08:00",
        }],
    }
app = make_app(root, lambda env: {"today.read"} if env.get("HTTP_AUTHORIZATION") == token else None, read)
server = make_server("127.0.0.1", 0, app, handler_class=Quiet)
print(server.server_port, flush=True)
server.serve_forever()
`;
  const child = spawn("python3", ["-B", "-c", script, dir, token], { stdio: ["ignore", "pipe", "pipe"] });
  const port = new Promise((resolve, reject) => {
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      const line = buf.split("\n")[0];
      if (line.trim()) resolve(Number(line.trim()));
    });
    child.on("exit", (code) => reject(new Error(`core exited ${code}`)));
  });
  return { child, dir, token, port };
}

test("K3 loopback feeds the same Web handler and cancellation is bounded", async () => {
  const core = startCore();
  try {
    const port = await core.port;
    const adapter = (date, signal) =>
      fetch(`http://127.0.0.1:${port}/v1/today/extras?${new URLSearchParams({ date }).toString()}`, {
        headers: { Authorization: core.token },
        signal,
      });
    const response = await handleTodayExtras(makeRequest(), {
      enabled: true,
      guard: () => null,
      request: adapter,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const body = await response.json();
    assert.equal(body.date, target);
    assert.equal(body.slots[0].title, "跨日整理");
    assert.equal(body.slots[0].endsAt, `${target}T04:10:00+08:00`);

    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await handleTodayExtras(makeRequest(aborted.signal), {
      enabled: true,
      guard: () => null,
      request: adapter,
    });
    assert.equal(cancelled.status, 503);
    assert.equal((await cancelled.json()).code, "EXTRAS_UNAVAILABLE");
  } finally {
    core.child.kill("SIGTERM");
    rmSync(core.dir, { recursive: true, force: true });
  }
});
