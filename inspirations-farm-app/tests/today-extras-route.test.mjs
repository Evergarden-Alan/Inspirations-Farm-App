import test from "node:test";
import assert from "node:assert/strict";
import { handleTodayExtras } from "../src/lib/today-extras-handler.ts";
import { validateToday } from "../src/lib/today-contract.ts";

const target = "2026-12-24";
const valid = { date: target, revision: "s1", coverage: "complete", slots: [] };

function makeRequest(url = `http://localhost/api/today/extras?date=${target}`, signal) {
  const parsed = new URL(url);
  return {
    nextUrl: parsed,
    signal: signal ?? new AbortController().signal,
    cookies: { get: () => undefined },
    headers: new Headers(),
  };
}

function deps({ enabled = true, request = async () => Response.json(valid), denied = null } = {}) {
  return {
    enabled,
    request,
    guard: () => denied,
  };
}

test("auth rejection happens before any Core call", async () => {
  let calls = 0;
  const denied = Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const res = await handleTodayExtras(makeRequest(), deps({
    request: async () => { calls++; return Response.json(valid); },
    denied,
  }));
  assert.equal(res.status, 401);
  assert.equal(calls, 0);
});

test("disabled and unconfigured return safe 503 codes", async () => {
  const disabled = await handleTodayExtras(makeRequest(), deps({ enabled: false }));
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).code, "EXTRAS_DISABLED");
  const unconfigured = await handleTodayExtras(makeRequest(), {
    enabled: true, request: undefined, guard: () => null,
  });
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).code, "EXTRAS_UNCONFIGURED");
});

test("bad date, duplicate param, out-of-range year return 400 without Core calls", async () => {
  let calls = 0;
  const request = async () => { calls++; return Response.json(valid); };
  for (const url of [
    "http://localhost/api/today/extras?date=2026-02-30",
    "http://localhost/api/today/extras?date=2026-12-24&date=2026-12-24",
    "http://localhost/api/today/extras?date=1999-12-31",
    "http://localhost/api/today/extras?date=2100-01-01",
    "http://localhost/api/today/extras?other=1",
  ]) {
    const res = await handleTodayExtras(makeRequest(url), deps({ request }));
    assert.equal(res.status, 400, url);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  }
  assert.equal(calls, 0);
});

test("upstream rejection, wrong date, timeout and oversize map to 503 without logout", async () => {
  for (const request of [
    async () => Response.json({ error: "identity" }, { status: 401 }),
    async () => Response.json({ date: "2026-12-25", revision: "s1", coverage: "complete", slots: [] }),
    async () => new Response(new Uint8Array(131073), { status: 200 }),
    async () => new Promise(() => {}),
  ]) {
    const res = await handleTodayExtras(makeRequest(), {
      enabled: true, request, guard: () => null,
    });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "EXTRAS_UNAVAILABLE");
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  }
});

test("valid complete and partial payloads pass through validated shape", async () => {
  for (const coverage of ["complete", "partial"]) {
    const payload = { date: target, revision: "s1", coverage, slots: [
      { ruleId: "demo", slotId: "review", localStartDate: "2026-12-25", title: "深夜整理",
        startsAt: "2026-12-25T01:00:00+08:00", endsAt: null },
    ] };
    const res = await handleTodayExtras(makeRequest(), deps({ request: async () => Response.json(payload) }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), validateToday(target, payload));
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  }
});
