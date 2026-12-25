import test from "node:test";
import assert from "node:assert/strict";
import {
  handleScheduleRead,
  handleSchedulePreview,
  handleScheduleWrite,
  handleScheduleOperation,
  envScheduleAdapter,
} from "../src/lib/schedule-handler.ts";

function makeRequest(url, { method = "GET", body, signal } = {}) {
  const parsed = new URL(url);
  const raw = body === undefined ? undefined : JSON.stringify(body);
  return {
    nextUrl: parsed,
    signal: signal ?? new AbortController().signal,
    headers: new Headers(raw ? { "content-length": String(new TextEncoder().encode(raw).length) } : {}),
    text: async () => raw ?? "",
  };
}

const deps = (adapter, extra = {}) => ({ enabled: true, adapter, guard: () => null, ...extra });

test("read/preview/write/operation split and disabled state", async () => {
  let calls = [];
  const adapter = async (path, init) => {
    calls.push({ path, method: init.method, body: init.body });
    if (path.startsWith("/api/schedule-rules?")) {
      return Response.json({ date: "2026-12-24", revision: "s1", rules: [], exceptions: [] });
    }
    if (path === "/api/schedule-rules/preview") return Response.json({ baseRevision: "s1", preview: { days: [], slots: [] } });
    if (path === "/api/schedule-rules") return Response.json({ operationId: "op", state: "committed", revision: "s2", ruleId: "r" });
    if (path.endsWith("/exceptions")) return Response.json({ operationId: "op", state: "committed", revision: "s3", ruleId: "r" });
    if (path.startsWith("/api/schedule-operations/")) return Response.json({ operationId: "op", state: "committed", revision: "s2", ruleId: "r" });
    return Response.json({}, { status: 404 });
  };
  const read = await handleScheduleRead(makeRequest("http://localhost/api/schedule-rules?date=2026-12-24"), deps(adapter));
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("Cache-Control"), "private, no-store");
  const preview = await handleSchedulePreview(
    makeRequest("http://localhost/api/schedule-rules/preview", { method: "POST", body: { operationId: "op", baseRevision: "s1", confirmed: true, action: "create", rule: { ruleId: "r" } } }),
    deps(adapter),
  );
  assert.equal(preview.status, 200);
  const write = await handleScheduleWrite(
    makeRequest("http://localhost/api/schedule-rules", { method: "POST", body: { ruleId: "r" } }),
    deps(adapter),
  );
  assert.equal(write.status, 200);
  const exception = await handleScheduleWrite(
    makeRequest("http://localhost/api/schedule-rules/r/exceptions", { method: "POST", body: { ruleId: "r" } }),
    deps(adapter),
    "r",
  );
  assert.equal(exception.status, 200);
  const mismatch = await handleScheduleWrite(
    makeRequest("http://localhost/api/schedule-rules/r/exceptions", { method: "POST", body: { ruleId: "other" } }),
    deps(adapter),
    "r",
  );
  assert.equal(mismatch.status, 400);
  const operation = await handleScheduleOperation(
    makeRequest("http://localhost/api/schedule-operations/op"),
    deps(adapter),
    "op",
  );
  assert.equal(operation.status, 200);
  assert.deepEqual(calls.map((c) => c.path), [
    "/api/schedule-rules?date=2026-12-24",
    "/api/schedule-rules/preview",
    "/api/schedule-rules",
    "/api/schedule-rules/r/exceptions",
    "/api/schedule-operations/op",
  ]);
  const disabled = await handleScheduleRead(
    makeRequest("http://localhost/api/schedule-rules?date=2026-12-24"),
    { enabled: false, guard: () => null, adapter },
  );
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).code, "EXTRAS_DISABLED");
  const unconfigured = await handleScheduleWrite(
    makeRequest("http://localhost/api/schedule-rules", { method: "POST", body: {} }),
    { enabled: true, guard: () => null },
  );
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).code, "EXTRAS_UNCONFIGURED");
});

test("guard runs before everything and errors are mapped", async () => {
  let calls = 0;
  const denied = Response.json({ ok: false }, { status: 401 });
  const res = await handleScheduleRead(
    makeRequest("http://localhost/api/schedule-rules?date=2026-12-24"),
    { enabled: true, guard: () => denied, adapter: async () => { calls++; return Response.json({}); } },
  );
  assert.equal(res.status, 401);
  assert.equal(calls, 0);
  const big = "x".repeat(40000);
  const tooLarge = await handleSchedulePreview(
    makeRequest("http://localhost/api/schedule-rules/preview", { method: "POST", body: { value: big } }),
    deps(async () => { calls++; return Response.json({}); }),
  );
  assert.equal(tooLarge.status, 413);
  assert.equal(calls, 0);
  for (const [upstream, expected] of [[401, 503], [403, 503], [409, 409], [400, 400], [200, 200]]) {
    const response = await handleScheduleWrite(
      makeRequest("http://localhost/api/schedule-rules", { method: "POST", body: { ruleId: "r" } }),
      deps(async () => Response.json({ code: "RULE_EXISTS" }, { status: upstream })),
    );
    assert.equal(response.status, expected);
  }
  const badDate = await handleScheduleRead(
    makeRequest("http://localhost/api/schedule-rules?date=2026-02-30"),
    deps(async () => { calls++; return Response.json({}); }),
  );
  assert.equal(badDate.status, 400);
  const timeout = await handleScheduleRead(
    makeRequest("http://localhost/api/schedule-rules?date=2026-12-24"),
    deps(() => new Promise(() => {})),
  );
  assert.equal(timeout.status, 503);
  assert.equal((await timeout.json()).code, "EXTRAS_UNAVAILABLE");
});

test("read capability works without write token and writes require write capability", async () => {
  const keys = ["FARM_SCHEDULE_ENABLED", "FARM_CORE_BASE_URL", "FARM_CORE_READ_TOKEN", "FARM_CORE_WRITE_TOKEN", "FARM_SCHEDULE_WRITE_ENABLED"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(envScheduleAdapter(), undefined);
    process.env.FARM_SCHEDULE_ENABLED = "1";
    process.env.FARM_CORE_BASE_URL = "http://127.0.0.1:1";
    process.env.FARM_CORE_READ_TOKEN = "read";
    const adapter = envScheduleAdapter();
    assert.ok(adapter, "read-only schedule config must still be configured");
    // Preview is a read operation even though it uses POST.
    let capturedAuth = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      capturedAuth = init.headers.Authorization;
      return Response.json({ ok: true });
    };
    try {
      await adapter("/api/schedule-rules", { method: "GET" });
      assert.equal(capturedAuth, "Bearer read");
      await adapter("/api/schedule-rules/preview", { method: "POST", body: {} });
      assert.equal(capturedAuth, "Bearer read");
      await assert.rejects(() => adapter("/api/schedule-rules", { method: "POST", body: {} }));
    } finally {
      globalThis.fetch = originalFetch;
    }
    const writeDisabled = await handleScheduleWrite(
      makeRequest("http://localhost/api/schedule-rules", { method: "POST", body: { ruleId: "r" } }),
      { enabled: true, writeEnabled: false, guard: () => null, adapter: async () => { throw new Error("should not call"); } },
    );
    assert.equal(writeDisabled.status, 503);
    assert.equal((await writeDisabled.json()).code, "SCHEDULE_WRITE_DISABLED");
    const receipt404 = await handleScheduleOperation(
      makeRequest("http://localhost/api/schedule-operations/op"),
      deps(async () => Response.json({ state: "pending_verification", operationId: "op" }, { status: 404 })),
      "op",
    );
    assert.equal(receipt404.status, 404);
    assert.equal((await receipt404.json()).state, "pending_verification");
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
