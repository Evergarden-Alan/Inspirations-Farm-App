import test from "node:test";
import assert from "node:assert/strict";
import { FeedIntentRegistry } from "../src/features/discover/feed-intents.ts";
import { applyQueryPatch, buildPageUrl, EMPTY_QUERY, queryKey, feedCommandPath } from "../src/features/discover/use-feed.ts";

const input = { itemId: "1", action: "save", value: true, baseRevision: 0, sourceRevision: 1 };

test("reserve is synchronous and survives pending until verified", () => {
  const registry = new FeedIntentRegistry();
  const first = registry.reserve(input);
  assert.ok(first);
  assert.match(first.operationId, /^[A-Za-z0-9_-]{16,80}$/);
  assert.equal(first.phase, "sending");
  assert.equal(registry.reserve(input), null, "second click must not create a new operation");
  registry.markPending(first.operationId);
  assert.equal(registry.getSnapshot().phase, "pending");
  assert.equal(registry.reserve({ ...input, action: "intent", value: "interested" }), null);
  registry.release(first.operationId);
  assert.equal(registry.getSnapshot(), null, "release cannot clear a pending reservation");
  registry.clear(first.operationId);
  assert.equal(registry.getSnapshot(), null);
  const next = registry.reserve(input);
  assert.notEqual(next.operationId, first.operationId, "a new user confirmation gets a new id");
});

test("release unlocks a rejected operation", () => {
  const registry = new FeedIntentRegistry();
  const record = registry.reserve(input);
  registry.release(record.operationId);
  assert.equal(registry.getSnapshot(), null);
  assert.ok(registry.reserve(input));
});

test("query patch enforces not_now and filter constraints", () => {
  assert.equal(applyQueryPatch(EMPTY_QUERY, { intent: "not_now" }).view, "all");
  assert.equal(applyQueryPatch({ ...EMPTY_QUERY, view: "saved" }, { intent: "not_now" }).view, "saved");
  assert.equal(applyQueryPatch(EMPTY_QUERY, { group: "fresh" }).group, "fresh");
  assert.equal(applyQueryPatch({ ...EMPTY_QUERY, group: "fresh" }, { view: "all" }).group, null);
  assert.equal(applyQueryPatch(EMPTY_QUERY, { sort: "deadline" }).sort, "recent");
  assert.equal(applyQueryPatch({ ...EMPTY_QUERY, view: "all" }, { sort: "deadline" }).sort, "deadline");
  assert.equal(applyQueryPatch(EMPTY_QUERY, { unknownCity: true, city: "北京" }).city, "");
  assert.equal(applyQueryPatch({ ...EMPTY_QUERY, unknownCity: true }, { city: "北京" }).unknownCity, false);
  assert.equal(applyQueryPatch(EMPTY_QUERY, { q: "x".repeat(100) }).q.length, 64);
  assert.equal(applyQueryPatch(EMPTY_QUERY, { city: "x".repeat(100) }).city.length, 40);
});

test("page url carries only non-empty filters and stable digest", () => {
  const url = buildPageUrl({ ...EMPTY_QUERY, view: "all", sort: "deadline", q: " Python ", city: "北京" }, null);
  assert.match(url, /^\/api\/feed\?/);
  assert.ok(!url.includes("cursor="));
  assert.ok(!url.includes("unknownCity="));
  assert.match(url, /q=Python/);
  assert.notEqual(queryKey({ ...EMPTY_QUERY, q: "a" }), queryKey({ ...EMPTY_QUERY, q: "b" }));
  assert.equal(feedCommandPath("7", "position"), "/api/feed/7/positions");
  assert.equal(feedCommandPath("7", "intent"), "/api/feed/7/state");
});
