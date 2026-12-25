import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleFeedRead, handleFeedWrite } from "../src/lib/feed-handler.ts";
import { envFeedAdapter } from "../src/lib/feed-handler.ts";

function makeRequest(url, { body, headers = {}, signal } = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const h = new Headers(headers);
  if (raw) h.set("content-length", String(new TextEncoder().encode(raw).length));
  return {
    nextUrl: new URL(url),
    signal: signal ?? new AbortController().signal,
    headers: h,
    text: async () => raw ?? "",
  };
}

function startCore() {
  const dir = mkdtempSync(join(tmpdir(), "farm-feed-"));
  const readToken = `Bearer read-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const writeToken = `Bearer write-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const script = `
import json, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Thread
from wsgiref.simple_server import make_server, WSGIRequestHandler
sys.path.insert(0, ${JSON.stringify(join(process.cwd(), "..", "personal-core"))})
sys.path.insert(0, ${JSON.stringify(join(process.cwd(), "..", "personal-core", "tests"))})
from farm_core.store import initialize
from feed.repository import ingest
from service.feed_app import make_feed_app
from test_job_batch import batch

class Quiet(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass

root = Path(sys.argv[1]).resolve()
read_token = sys.argv[2]
write_token = sys.argv[3]
initialize(root)
ingest(root, *batch(1))
now = lambda: datetime(2026, 12, 24, 12, 0, tzinfo=timezone(timedelta(hours=8)))
def authorize(env):
    auth = env.get("HTTP_AUTHORIZATION")
    if auth == read_token:
        return {"feed.read"}
    if auth == write_token:
        return {"feed.read", "feed.write"}
    return None
app = make_feed_app(root, authorize, now)
server = make_server("127.0.0.1", 0, app, handler_class=Quiet)
print(server.server_port, flush=True)
server.serve_forever()
`;
  const child = spawn("python3", ["-B", "-c", script, dir, readToken, writeToken], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (c) => { stderr += c.toString(); });
  const port = new Promise((resolve, reject) => {
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      const line = buf.split("\n")[0];
      if (line.trim()) resolve(Number(line.trim()));
    });
    child.on("exit", (code) => reject(new Error(`core exited ${code}: ${stderr.slice(-400)}`)));
  });
  return { child, dir, readToken, writeToken, port };
}

function adapterFor(port, token, handler) {
  return async (path, init) => {
    if (handler) return handler(path, init);
    return fetch(`http://127.0.0.1:${port}${path}`, {
      method: init.method,
      headers: {
        Authorization: token,
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
      redirect: "error",
      cache: "no-store",
    });
  };
}

test("feed loopback: list/detail snapshot, receipts, writes and no-store", async () => {
  const core = startCore();
  try {
    const port = await core.port;
    const readAdapter = adapterFor(port, core.readToken);
    const readDeps = { enabled: true, adapter: readAdapter, guard: () => null };

    const listRes = await handleFeedRead(makeRequest("http://x/api/feed?view=all"), { kind: "list" }, readDeps);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("Cache-Control"), "private, no-store");
    const list = await listRes.json();
    assert.equal(list.matched, 1);
    const itemId = list.items[0].itemId;

    const detailRes = await handleFeedRead(makeRequest(`http://x/api/feed/${itemId}?snapshot=${list.snapshot}`), { kind: "detail", itemId }, readDeps);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.snapshot, list.snapshot);
    assert.equal(detail.itemId, itemId);
    assert.equal(detail.sourceRevision, 1);

    const absent = await handleFeedRead(makeRequest("http://x/api/feed/999"), { kind: "detail", itemId: "999" }, readDeps);
    assert.equal(absent.status, 404);
    assert.equal((await absent.json()).code, "ITEM_NOT_FOUND");
    const badId = await handleFeedRead(makeRequest("http://x/api/feed/0"), { kind: "detail", itemId: "0" }, readDeps);
    assert.equal(badId.status, 404);

    // Write via a token that lacks feed.write is rejected upstream (403 → 503, no leak).
    const noWrite = await handleFeedWrite(makeRequest(`http://x/api/feed/${itemId}/state`, { body: { operationId: "loopback-00000001", baseRevision: 0, sourceRevision: 1, action: "save", value: true } }), { kind: "state", itemId }, { enabled: true, writeEnabled: true, adapter: adapterFor(port, core.readToken), guard: () => null });
    assert.equal(noWrite.status, 503);
    assert.equal((await noWrite.json()).code, "FEED_UNAVAILABLE");

    const writeDeps = { enabled: true, writeEnabled: true, adapter: adapterFor(port, core.writeToken), guard: () => null };
    const writeRes = await handleFeedWrite(makeRequest(`http://x/api/feed/${itemId}/state`, { body: { operationId: "loopback-00000001", baseRevision: 0, sourceRevision: 1, action: "save", value: true } }), { kind: "state", itemId }, writeDeps);
    assert.equal(writeRes.status, 200);
    const receipt = await writeRes.json();
    assert.equal(receipt.operationId, "loopback-00000001");
    assert.equal(receipt.appliedRevision, 1);

    const receiptRes = await handleFeedRead(makeRequest("http://x/api/feed/operations/loopback-00000001"), { kind: "receipt", operationId: "loopback-00000001" }, readDeps);
    assert.equal(receiptRes.status, 200);
    assert.deepEqual(await receiptRes.json(), receipt);
    const unknown = await handleFeedRead(makeRequest("http://x/api/feed/operations/loopback-00000002"), { kind: "receipt", operationId: "loopback-00000002" }, readDeps);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).code, "RECEIPT_UNKNOWN");

    const conflict = await handleFeedWrite(makeRequest(`http://x/api/feed/${itemId}/state`, { body: { operationId: "loopback-00000003", baseRevision: 0, sourceRevision: 1, action: "save", value: false } }), { kind: "state", itemId }, writeDeps);
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "REVISION_CONFLICT");
    const duplicate = await handleFeedWrite(makeRequest(`http://x/api/feed/${itemId}/state`, { body: { operationId: "loopback-00000001", baseRevision: 0, sourceRevision: 1, action: "save", value: true } }), { kind: "state", itemId }, writeDeps);
    assert.equal(duplicate.status, 200);
    assert.deepEqual(await duplicate.json(), receipt);

    const after = await (await handleFeedRead(makeRequest("http://x/api/feed?view=saved"), { kind: "list" }, readDeps)).json();
    assert.equal(after.matched, 1);
    assert.equal(after.items[0].saved, true);
    assert.equal(after.items[0].userRevision, 1);

    const positions = await handleFeedWrite(makeRequest(`http://x/api/feed/${itemId}/positions`, { body: { operationId: "loopback-00000004", baseRevision: 1, sourceRevision: 1, action: "position", value: "行为组" } }), { kind: "positions", itemId }, writeDeps);
    assert.equal(positions.status, 200);
    const posReceipt = await positions.json();
    assert.match(posReceipt.positionId, /^[a-f0-9-]{36}$/);
  } finally {
    core.child.kill("SIGTERM");
    rmSync(core.dir, { recursive: true, force: true });
  }
});

test("feed loopback rejects oversized, slow, bad utf8 and redirect responses", async () => {
  const deps = (handler) => ({ enabled: true, adapter: handler, guard: () => null });
  const big = new Response(new Uint8Array(131073).fill(0x61), { status: 200 });
  assert.equal((await handleFeedRead(makeRequest("http://x/api/feed"), { kind: "list" }, deps(async () => big))).status, 503);
  const badUtf8 = new Response(new Uint8Array([0xff]), { status: 200 });
  assert.equal((await handleFeedRead(makeRequest("http://x/api/feed"), { kind: "list" }, deps(async () => badUtf8))).status, 503);
  const slow = deps(() => new Promise(() => {}));
  const started = Date.now();
  const slowRes = await handleFeedRead(makeRequest("http://x/api/feed"), { kind: "list" }, { ...slow, budgetMs: 30 });
  assert.equal(slowRes.status, 503);
  assert.ok(Date.now() - started < 1200);
  const redirect = new Response("", { status: 302, headers: { location: "https://example.invalid" } });
  assert.equal((await handleFeedRead(makeRequest("http://x/api/feed"), { kind: "list" }, deps(async () => redirect))).status, 503);
  // Broken upstream is a 503; upstream 401 must not become a Web 401.
  const upstream401 = new Response("{}", { status: 401 });
  assert.equal((await handleFeedRead(makeRequest("http://x/api/feed"), { kind: "list" }, deps(async () => upstream401))).status, 503);
});

test("feed loopback env adapter requires all server-side config", () => {
  const keys = ["FARM_FEED_ENABLED", "FARM_FEED_WRITE_ENABLED", "FARM_CORE_BASE_URL", "FARM_FEED_READ_TOKEN", "FARM_FEED_WRITE_TOKEN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(envFeedAdapter(), undefined);
    process.env.FARM_FEED_ENABLED = "1";
    process.env.FARM_CORE_BASE_URL = "http://127.0.0.1:1";
    assert.equal(envFeedAdapter(), undefined);
    process.env.FARM_FEED_READ_TOKEN = "r";
    assert.ok(envFeedAdapter());
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
