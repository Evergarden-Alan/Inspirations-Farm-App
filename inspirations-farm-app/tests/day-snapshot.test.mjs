import assert from "node:assert/strict";
import test from "node:test";
import {
  expectedDailyPath,
  snapshotFromJournal,
  responseToDaySnapshot,
  isReadySnapshotFor,
  loadingDaySnapshot,
  errorDaySnapshot,
} from "../src/lib/day-snapshot.ts";

test("missing is distinct from read error and path/date must match", () => {
  const date = "2026-12-24";
  assert.deepEqual(snapshotFromJournal(date, { exists: false }), { date, status: "missing" });
  const ready = snapshotFromJournal(date, {
    exists: true,
    path: expectedDailyPath(date),
    sha: "a".repeat(40),
    content: "---\n---\n# 当日日程\n",
    tasks: [],
  });
  assert.equal(ready.status, "ready");
  assert.equal(isReadySnapshotFor(ready, date), true);
  const wrongPath = snapshotFromJournal(date, {
    exists: true,
    path: "Journal/Daily/2026-12-25.md",
    sha: "a".repeat(40),
    content: "x",
  });
  assert.equal(wrongPath.status, "error");
  assert.equal(responseToDaySnapshot(date, { ok: false, error: "503" }).status, "error");
  assert.equal(responseToDaySnapshot(date, { ok: true, exists: false }).status, "missing");
  const apiReady = responseToDaySnapshot(date, {
    ok: true,
    exists: true,
    path: expectedDailyPath(date),
    sha: "b".repeat(40),
    content: "---\ndate: 2026-12-24\n---\n# 当日日程\n- [ ] 合成任务\n",
  });
  assert.equal(apiReady.status, "ready");
  assert.equal(apiReady.tasks?.[0]?.displayText, "合成任务");
  assert.equal(loadingDaySnapshot(date).status, "loading");
  assert.equal(errorDaySnapshot(date, "read-failed").status, "error");
});
