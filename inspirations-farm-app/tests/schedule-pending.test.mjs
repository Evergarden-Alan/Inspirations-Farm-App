import test from "node:test";
import assert from "node:assert/strict";
import {
  SchedulePendingRegistry,
  classifyScheduleReplay,
} from "../src/features/daily/schedule-pending.ts";

const rule = { ruleId: "r1", name: "x", timezone: "Asia/Shanghai", effectiveFrom: "2026-12-24",
  effectiveUntil: null, weekdays: [4], enabled: true,
  slots: [{ slotId: "s", title: "课", start: "10:00", end: null, endDayOffset: 0 }] };
const command = { operationId: "op-1", baseRevision: "s1", confirmed: true, action: "create", rule };

test("replay results separate success, definite rejection and unknown (no automatic retry)", () => {
  assert.equal(classifyScheduleReplay({ status: 200, data: { state: "committed" } }).kind, "ok");
  assert.equal(classifyScheduleReplay({ status: 200, data: { state: "duplicate" } }).kind, "ok");
  assert.equal(classifyScheduleReplay({ status: 409, data: { code: "STALE_REVISION" } }).kind, "rejected");
  assert.equal(classifyScheduleReplay({ status: 409, data: { code: "STALE_REVISION" } }).code, "STALE_REVISION");
  assert.equal(classifyScheduleReplay({ status: 409, data: { code: "OPERATION_ID_CONFLICT" } }).kind, "rejected");
  assert.equal(classifyScheduleReplay({ status: 400, data: { code: "INVALID_COMMAND" } }).kind, "rejected");
  assert.equal(classifyScheduleReplay({ status: 404, data: { state: "pending_verification" } }).kind, "unknown");
  assert.equal(classifyScheduleReplay({ status: 503, data: { code: "SCHEDULE_WRITE_DISABLED" } }).kind, "rejected");
  assert.equal(classifyScheduleReplay({ status: 503, data: { code: "EXTRAS_UNAVAILABLE" } }).kind, "unknown");
  assert.equal(classifyScheduleReplay(null).kind, "unknown");
});

test("registry reservation releases only matching operation and allows another target", () => {
  const registry = new SchedulePendingRegistry();
  const a = registry.reserve("op-a", "rule:r1", command, "/api/schedule-rules");
  assert.ok(a);
  assert.equal(registry.reserve("op-a2", "rule:r1", command), null);
  assert.ok(registry.reserve("op-b", "rule:r2", command, "/api/schedule-rules/r2/exceptions"));
  registry.markPending("op-a");
  registry.clear("op-a");
  assert.equal(registry.snapshot().map((r) => r.operationId).join(","), "op-b");
  registry.clear("op-b");
  assert.equal(registry.snapshot().length, 0);
});
