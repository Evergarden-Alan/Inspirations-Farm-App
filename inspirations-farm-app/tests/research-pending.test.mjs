import test from "node:test";
import assert from "node:assert/strict";
import { ResearchPendingRegistry } from "../src/features/research/pending.ts";

function cmd(id, target, rev = 0) {
  return { operationId: id, target, expectedRevision: rev, action: "setFlags", payload: { saved: true, later: false } };
}

test("different targets reserve independently and same target double click sends once", () => {
  const registry = new ResearchPendingRegistry();
  const a = registry.reserve(cmd("op-a", "work:w1"));
  assert.ok(a);
  assert.equal(registry.reserve(cmd("op-a2", "work:w1")), null);
  assert.ok(registry.reserve(cmd("op-b", "work:w2")));
  assert.ok(registry.reserve(cmd("op-c", "preferences")));
  assert.equal(registry.snapshot().length, 3);
  assert.equal(registry.forTarget("work:w1").length, 1);
});

test("sending -> pending -> resolved phases and unknown errors stay pending", () => {
  const registry = new ResearchPendingRegistry();
  const record = registry.reserve(cmd("op-1", "work:w1"), "草稿");
  assert.equal(record.phase, "sending");
  registry.markPending("op-1", "草稿");
  assert.equal(registry.activeForTarget("work:w1").phase, "pending");
  // Same target remains locked while result unknown; another target still free.
  assert.equal(registry.reserve(cmd("op-2", "work:w1")), null);
  assert.ok(registry.reserve(cmd("op-3", "work:w2")));
  registry.resolve("op-1", { operationId: "op-1", target: "work:w1", revision: 1, action: "setFlags", appliedAt: "t" });
  assert.equal(registry.activeForTarget("work:w1"), null);
  assert.equal(registry.unresolved().length, 1);
  assert.ok(registry.reserve(cmd("op-4", "work:w1", 1)));
});

test("release on definite conflict frees target and drops draft", () => {
  const registry = new ResearchPendingRegistry();
  registry.reserve(cmd("op-1", "work:w1"), "草稿");
  registry.release("op-1");
  assert.equal(registry.forTarget("work:w1").length, 0);
  assert.ok(registry.reserve(cmd("op-2", "work:w1")));
});

test("replayed operation id after page loss is not duplicated", () => {
  const registry = new ResearchPendingRegistry();
  registry.reserve(cmd("op-1", "work:w1"));
  assert.equal(registry.reserve(cmd("op-1", "work:w1")), null);
  registry.markPending("op-1");
  registry.markPending("op-1");
  assert.equal(registry.forTarget("work:w1").length, 1);
});

test("resolved records drop note text; multiple targets stay independently verifiable", () => {
  const registry = new ResearchPendingRegistry();
  registry.reserve({ ...cmd("op-note", "work:w1"), action: "checkpoint", payload: { vid: "v1", stage: 2, text: "私人正文", locator: "" } }, "私人正文");
  registry.markPending("op-note", "私人正文");
  registry.reserve(cmd("op-other", "work:w2"), "另一个正文");
  registry.markPending("op-other", "另一个正文");
  registry.resolve("op-note", { operationId: "op-note", target: "work:w1", revision: 1, action: "checkpoint", appliedAt: "t" });
  const resolved = registry.snapshot().find((record) => record.operationId === "op-note");
  assert.equal(resolved.phase, "resolved");
  assert.equal(resolved.draft, undefined);
  assert.equal(JSON.stringify(resolved.command.payload).includes("私人正文"), false);
  assert.equal(registry.unresolved().map((record) => record.operationId).join(","), "op-other");
  assert.ok(registry.activeForTarget("work:w2"));
  registry.forget("op-note");
  assert.equal(registry.snapshot().some((record) => record.operationId === "op-note"), false);
  assert.equal(registry.snapshot().length, 1);
  registry.clearAll();
  assert.equal(registry.unresolved().length, 0);
  assert.equal(registry.snapshot().length, 0);
});

// --- W2: original-id replay handling shared with first submission ---
import { classifyCommandResult, rememberResolvedRefresh, takeResolvedRefresh } from "../src/features/research/pending.ts";

test("command outcomes distinguish definite rejection, unknown and success without auto-retry", () => {
  assert.equal(classifyCommandResult({ status: 200, receipt: { operationId: "op", target: "work:w", revision: 2, action: "setFlags", appliedAt: "t" } }).kind, "ok");
  assert.equal(classifyCommandResult({ status: 409, code: "REVISION_CONFLICT" }).kind, "conflict");
  assert.equal(classifyCommandResult({ status: 409, code: "OPERATION_CONFLICT" }).kind, "operation_conflict");
  assert.equal(classifyCommandResult({ status: 404, code: "NOT_FOUND" }).kind, "rejected");
  assert.equal(classifyCommandResult({ status: 400, code: "INVALID_INPUT" }).kind, "rejected");
  assert.equal(classifyCommandResult({ status: 413, code: "TOO_LARGE" }).kind, "rejected");
  assert.equal(classifyCommandResult({ status: 503, code: "RESEARCH_WRITE_DISABLED" }).kind, "rejected");
  // 503 unavailable / write failure is unknown and stays pending (no automatic replay).
  assert.equal(classifyCommandResult({ status: 503, code: "RESEARCH_UNAVAILABLE" }).kind, "unknown");
  assert.equal(classifyCommandResult({ status: 500 }).kind, "unknown");
  assert.equal(classifyCommandResult(null).kind, "unknown");
});

test("resolved replay keeps refresh info after forgetting the record", () => {
  const registry = new ResearchPendingRegistry();
  const record = registry.reserve(cmd("op-r", "work:w1"), "草稿");
  registry.markPending("op-r", "草稿");
  registry.resolve("op-r", { operationId: "op-r", target: "work:w1", revision: 1, action: "setFlags", appliedAt: "t" });
  rememberResolvedRefresh(registry, record, { operationId: "op-r", target: "work:w1", revision: 1, action: "setFlags", appliedAt: "t" });
  registry.forget("op-r");
  // Refresh info stays available for the event listener even after forget.
  const infoAfter = takeResolvedRefresh(registry, "op-r");
  assert.equal(infoAfter?.target, "work:w1");
  assert.equal(infoAfter?.command?.operationId, "op-r");
  registry.clearAll();
  assert.equal(takeResolvedRefresh(registry, "op-r"), null);
});

test("forget on rejection releases only the matching target and keeps other pending targets", () => {
  const registry = new ResearchPendingRegistry();
  registry.reserve(cmd("op-a", "work:w1"), "A稿");
  registry.reserve(cmd("op-b", "work:w2"), "B稿");
  registry.markPending("op-a", "A稿");
  registry.markPending("op-b", "B稿");
  registry.release("op-a");
  assert.equal(registry.unresolved().map((r) => r.operationId).join(","), "op-b");
  assert.ok(registry.activeForTarget("work:w2"));
  assert.equal(registry.activeForTarget("work:w1"), null);
  assert.equal(registry.snapshot().find((r) => r.operationId === "op-a"), undefined);
});
