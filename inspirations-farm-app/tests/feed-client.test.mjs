import test from "node:test";
import assert from "node:assert/strict";
import { readFeedPage, readFeedDetail, postFeedCommand } from "../src/lib/feed-client.ts";

const page = {
  asOfDay: "2026-12-24", snapshot: "a".repeat(64), latest: null, lastUsableAt: null,
  todayMentions: 0, savedDeadlineChanges: 0,
  briefCounts: { due: 0, changed: 0, fresh: 0, later: 0 }, matched: 0, items: [], next: null,
};
const detail = {
  ...page, itemId: "1", sourceRevision: 1, userRevision: 0, saved: false, readState: "unread",
  intent: "none", briefGroup: null, title: "示例", org: "甲校", city: null, todayMention: false,
  firstSeenDate: "2026-12-20", deadlineKind: "long_term", deadlineDate: null, changed: null,
  positionCount: 0, sourceUrl: "https://example.invalid/ad/1", verifiedAt: null,
  deadlineRaw: null, previousDeadlineRaw: null, changedOn: null, evidence: null, positions: [],
};
const opts = (request, extra = {}) => ({ request, signal: new AbortController().signal, budgetMs: 40, ...extra });

test("page and detail validate and map stable errors", async () => {
  const ok = await readFeedPage("/api/feed", opts(async () => Response.json(page)));
  assert.equal(ok.matched, 0);
  const good = await readFeedDetail("/api/feed/1", opts(async () => Response.json(detail)));
  assert.equal(good.itemId, "1");
  for (const [status, code] of [[404, "ITEM_NOT_FOUND"], [409, "SNAPSHOT_CHANGED"], [400, "INVALID_INPUT"], [503, "FEED_UNAVAILABLE"]]) {
    await assert.rejects(readFeedPage("/api/feed", opts(async () => Response.json({}, { status }))), (err) => err.status === status && err.code === code);
  }
  await assert.rejects(readFeedPage("/api/feed", opts(async () => Response.json({ ...page, matched: "x" }))), /FEED_UNAVAILABLE/);
  await assert.rejects(readFeedDetail("/api/feed/1", opts(async () => Response.json({ ...detail, positions: "x" }))), /FEED_UNAVAILABLE/);
});

test("oversized streams, invalid utf8, invalid json and aborts are rejected", async () => {
  const streamOf = (chunks) => new Response(new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
  }), { status: 200 });
  await assert.rejects(readFeedPage("/api/feed", opts(async () => streamOf([new Uint8Array(131073).fill(0x61)]))), /FEED_UNAVAILABLE/);
  await assert.rejects(readFeedPage("/api/feed", opts(async () => streamOf([new Uint8Array([0xff])]))), /FEED_UNAVAILABLE/);
  await assert.rejects(readFeedPage("/api/feed", opts(async () => new Response("not json", { status: 200 }))), /FEED_UNAVAILABLE/);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(readFeedPage("/api/feed", { request: async () => Response.json(page), signal: aborted.signal }), /FEED_UNAVAILABLE/);
});

test("total budget includes the initial fetch even if transport ignores abort", async () => {
  let calls = 0;
  const started = Date.now();
  await assert.rejects(readFeedPage("/api/feed", opts(() => { calls++; return new Promise(() => {}); }, { budgetMs: 30 })), /FEED_UNAVAILABLE/);
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 500);
});

test("slow body exceeds remaining budget and is cancelled", async () => {
  let cancelled = false;
  const slow = new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(readFeedPage("/api/feed", opts(async () => new Response(slow, { status: 200 }), { budgetMs: 30 })), /FEED_UNAVAILABLE/);
  assert.equal(cancelled, true);
});

test("post command returns validated receipt or stable rejection code", async () => {
  const body = { operationId: "abcdefghijklmnop", baseRevision: 0, sourceRevision: 1, action: "save", value: true };
  const receipt = { operationId: "abcdefghijklmnop", itemId: "1", appliedRevision: 1, positionId: null };
  const ok = await postFeedCommand("/api/feed/1/state", body, opts(async () => Response.json(receipt)));
  assert.equal(ok.status, 200);
  assert.equal(ok.receipt.appliedRevision, 1);
  const rejected = await postFeedCommand("/api/feed/1/state", body, opts(async () => Response.json({ code: "REVISION_CONFLICT" }, { status: 409 })));
  assert.deepEqual(rejected, { status: 409, code: "REVISION_CONFLICT" });
  await assert.rejects(postFeedCommand("/api/feed/1/state", body, opts(async () => new Promise(() => {}), { budgetMs: 30 })), /FEED_UNAVAILABLE/);
  await assert.rejects(postFeedCommand("/api/feed/1/state", body, opts(async () => Response.json({ ...receipt, itemId: 1 }))), /FEED_UNAVAILABLE/);
});
