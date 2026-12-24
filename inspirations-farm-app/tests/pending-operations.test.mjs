import assert from "node:assert/strict";
import test from "node:test";
import { createOperationId } from "../src/lib/operation-id.ts";
import { PendingOperationRegistry } from "../src/lib/pending-operation-registry.ts";

test("operation ids are unique UUID values", () => {
  const first = createOperationId();
  const second = createOperationId();
  assert.notEqual(first, second);
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

test("registry reserves an intent key until pending is cleared or non-pending released", () => {
  const registry = new PendingOperationRegistry();
  const first = registry.acquire({
    intentKey: "note:2026-12-24",
    kind: "addNote",
    targetDate: "2026-12-24",
    draft: "draft text",
  });
  assert.ok(first);
  assert.equal(first.targetDate, "2026-12-24");
  assert.equal(first.draft, "draft text");
  assert.equal(registry.acquire({ intentKey: "note:2026-12-24", kind: "addNote" }), null);

  registry.markPending(first);
  assert.deepEqual(registry.list().map((record) => record.operationId), [first.operationId]);
  registry.release(first);
  assert.equal(registry.isReserved("note:2026-12-24"), true);
  assert.deepEqual(registry.list().map((record) => record.operationId), [first.operationId]);
  registry.clear(first.operationId);
  assert.equal(registry.isReserved("note:2026-12-24"), false);
  assert.deepEqual(registry.list(), []);

  const second = registry.acquire({ intentKey: "note:2026-12-24", kind: "addNote" });
  assert.ok(second);
  assert.notEqual(second.operationId, first.operationId);
  registry.release(second);
  assert.equal(registry.isReserved("note:2026-12-24"), false);
  const third = registry.acquire({ intentKey: "note:2026-12-24", kind: "addNote" });
  assert.ok(third);
  assert.notEqual(third.operationId, second.operationId);
});

test("different intent keys reserve and become pending independently", () => {
  const registry = new PendingOperationRegistry();
  const note = registry.acquire({ intentKey: "note:2026-12-24", kind: "addNote", targetDate: "2026-12-24" });
  const attach = registry.acquire({ intentKey: "attach:2026-12-24:key", kind: "attachImage", targetDate: "2026-12-24" });
  assert.ok(note && attach);
  registry.markPending(note);
  registry.markPending(attach);
  assert.equal(registry.list().length, 2);
  assert.equal(registry.acquire({ intentKey: "note:2026-12-25", kind: "addNote" })?.kind, "addNote");
});
