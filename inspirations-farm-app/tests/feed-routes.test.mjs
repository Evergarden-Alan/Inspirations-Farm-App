import test from "node:test";
import assert from "node:assert/strict";
import { handleFeedRead, handleFeedWrite } from "../src/lib/feed-handler.ts";

const page = {
  asOfDay: "2026-12-24", snapshot: "a".repeat(64), latest: null, lastUsableAt: null,
  todayMentions: 0, savedDeadlineChanges: 0,
  briefCounts: { due: 0, changed: 0, fresh: 0, later: 0 }, matched: 0, items: [], next: null,
};
const detail = {
  ...page,
  itemId: "1", sourceRevision: 1, userRevision: 0, saved: false, readState: "unread",
  intent: "none", briefGroup: null, title: "示例", org: "甲校", city: null, todayMention: false,
  firstSeenDate: "2026-12-20", deadlineKind: "long_term", deadlineDate: null, changed: null,
  positionCount: 0, sourceUrl: "https://example.invalid/ad/1", verifiedAt: null,
  deadlineRaw: null, previousDeadlineRaw: null, changedOn: null, evidence: null, positions: [],
};

function req(url, { body, signal } = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  return {
    nextUrl: new URL(url),
    signal: signal ?? new AbortController().signal,
    headers: new Headers(raw ? { "content-length": String(new TextEncoder().encode(raw).length) } : {}),
    text: async () => raw ?? "",
  };
}

test("feed read handler: guard, disabled, configured and validation", async () => {
  let calls = 0;
  const adapter = async (path) => {
    calls++;
    if (path.startsWith("/v1/feed/1")) return Response.json(detail);
    return Response.json(page);
  };
  const deps = (extra = {}) => ({ enabled: true, adapter, guard: () => null, ...extra });
  const denied = await handleFeedRead(req("http://x/api/feed"), { kind: "list" }, { ...deps(), guard: () => Response.json({}, { status: 401 }) });
  assert.equal(denied.status, 401);
  assert.equal(calls, 0);
  const disabled = await handleFeedRead(req("http://x/api/feed"), { kind: "list" }, { enabled: false, guard: () => null, adapter });
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).code, "FEED_DISABLED");
  const unconfigured = await handleFeedRead(req("http://x/api/feed"), { kind: "list" }, { enabled: true, guard: () => null });
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).code, "FEED_UNCONFIGURED");
  const bad = await handleFeedRead(req("http://x/api/feed?view=nope"), { kind: "list" }, deps());
  assert.equal(bad.status, 400);
  const detailRes = await handleFeedRead(req("http://x/api/feed/1"), { kind: "detail", itemId: "1" }, deps());
  assert.equal(detailRes.status, 200);
  assert.equal((await detailRes.json()).itemId, "1");
  const missing = await handleFeedRead(req("http://x/api/feed/999"), { kind: "detail", itemId: "not-an-id" }, deps());
  assert.equal(missing.status, 404);
  const receipt = await handleFeedRead(req("http://x/api/feed/operations/discover-test-0001"), { kind: "receipt", operationId: "discover-test-0001" }, { enabled: true, guard: () => null, adapter: async () => Response.json({ operationId: "discover-test-0001", itemId: "1", appliedRevision: 1, positionId: null }) });
  assert.equal(receipt.status, 200);
  assert.equal(calls, 1);
});

test("feed write handler requires write switch and validates action/path", async () => {
  let calls = 0;
  const adapter = async () => {
    calls++;
    return Response.json({ operationId: "discover-test-0001", itemId: "1", appliedRevision: 1, positionId: null });
  };
  const body = { operationId: "discover-test-0001", baseRevision: 0, sourceRevision: 1, action: "save", value: true };
  const noWrite = await handleFeedWrite(req("http://x/api/feed/1/state", { body }), { kind: "state", itemId: "1" }, { enabled: true, writeEnabled: false, adapter, guard: () => null });
  assert.equal(noWrite.status, 503);
  const ok = await handleFeedWrite(req("http://x/api/feed/1/state", { body }), { kind: "state", itemId: "1" }, { enabled: true, writeEnabled: true, adapter, guard: () => null });
  assert.equal(ok.status, 200);
  const wrongAction = await handleFeedWrite(req("http://x/api/feed/1/positions", { body }), { kind: "positions", itemId: "1" }, { enabled: true, writeEnabled: true, adapter, guard: () => null });
  assert.equal(wrongAction.status, 400);
  const tooLarge = await handleFeedWrite(req("http://x/api/feed/1/state", { body: { ...body, value: "x".repeat(5000) } }), { kind: "state", itemId: "1" }, { enabled: true, writeEnabled: true, adapter, guard: () => null });
  assert.equal(tooLarge.status, 413);
  const upstream401 = await handleFeedWrite(req("http://x/api/feed/1/state", { body }), { kind: "state", itemId: "1" }, { enabled: true, writeEnabled: true, adapter: async () => Response.json({}, { status: 401 }), guard: () => null });
  assert.equal(upstream401.status, 503);
  assert.equal(calls, 1);
});
