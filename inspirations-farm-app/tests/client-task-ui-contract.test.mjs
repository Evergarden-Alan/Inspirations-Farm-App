import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("daily dashboard uses target-value task operations and never full-document updateDaily", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  assert.ok(!daily.includes('apiOperation("updateDaily"'));
  for (const kind of ["addTask", "addSubtask", "setTaskDone", "deleteTask", "saveFocusSession"]) {
    assert.match(daily, new RegExp(`apiOperation\\(\\s*"${kind}"`));
  }
  assert.match(daily, /setTaskDone",\s*\{\s*task:[^}]*done:\s*!/);
  assert.match(daily, /createTaskLocator/);
  assert.match(daily, /taskId/);
  assert.ok(!daily.includes("cascadeToggleAtLine"));
  assert.ok(!daily.includes("insertSubtaskLine"));
  assert.ok(!daily.includes("insertIntoDailySection"));
});

test("daily dashboard uses explicit DaySnapshot states and guards stale async work", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  const page = read("../src/app/(workspace)/page.tsx");
  assert.match(daily, /DaySnapshot/);
  assert.match(daily, /loadingDaySnapshot/);
  assert.match(daily, /errorDaySnapshot/);
  assert.match(daily, /responseToDaySnapshot/);
  assert.match(daily, /isReadySnapshotFor/);
  assert.match(daily, /previousReadyDate/);
  assert.match(daily, /snapshotEpochRef/);
  assert.match(daily, /requestEpoch/);
  assert.match(daily, /dateRef/);
  assert.match(daily, /if \(dateRef\.current !== requestDate\) return/);
  assert.ok(!daily.includes("interface DailyState"));
  assert.ok(!daily.includes("const [loading, setLoading]"));
  assert.match(daily, /读取失败/);
  assert.match(daily, /重试/);
  assert.match(daily, /返回/);
  assert.match(daily, /gateRef\.current\.cancel\(\)/);
  assert.match(page, /initialSnapshot=/);
  assert.match(page, /initialDate=/);
});

test("daily dashboard scopes drafts and pending operations by date", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  assert.match(daily, /draftsByDate/);
  assert.match(daily, /subtaskTarget/);
  assert.match(daily, /pendingOperations/);
  assert.match(daily, /targetDate/);
  assert.ok(!daily.includes("pendingOperationId"));
  assert.match(daily, /setTaskMenuFor\(null\)/);
  assert.match(daily, /setDeleteConfirmFor\(null\)/);
  assert.match(daily, /setDeletingTaskId\(null\)/);
  assert.match(daily, /原日期/);
});

test("logical day provider refreshes current date on mount before scheduling", () => {
  const provider = read("../src/components/app-shell/logical-day-provider.tsx");
  assert.match(provider, /setTimeout\(refresh, 0\)/);
});

test("jottings cancels old-date fetches and guards mutation responses", () => {
  const jottings = read("../src/features/jottings/jottings-card.tsx");
  assert.ok(!jottings.includes("useState(() => loadDateDraft"));
  assert.match(jottings, /dateRef/);
  assert.match(jottings, /dateRef\.current (?:!==|===) (?:requestDate|targetDate)/);
  assert.match(jottings, /gateRef\.current\.cancel\(\)/);
  assert.match(jottings, /usePendingOperations/);
  assert.match(jottings, /operationId: operation\.operationId/);
  assert.match(jottings, /getOperationStatus/);
});

test("new focus timers use the current tab owner and recovery clears broadcast", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  assert.match(daily, /getTabOwnerId/);
  assert.match(daily, /createFocusTimerState\([\s\S]*tabOwnerId/);
  assert.match(daily, /isFocusOwner/);
  assert.match(daily, /broadcastFocusCleared/);
  const timer = read("../src/features/focus/focus-timer.tsx");
  assert.match(timer, /broadcastFocusCleared/);
  const owner = read("../src/lib/focus-tab-owner.ts");
  assert.match(owner, /cleared/);
  assert.match(owner, /localStorage/);
});
