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
