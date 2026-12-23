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

test("daily dashboard validates initialDaily against viewDate and guards stale async mutations", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  const page = read("../src/app/(workspace)/page.tsx");
  assert.match(daily, /initialDate/);
  assert.match(daily, /initialMatchesView/);
  assert.match(daily, /dateRef/);
  assert.match(daily, /if \(dateRef\.current !== requestDate\) return/);
  assert.match(page, /initialDate=/);
});

test("logical day provider refreshes current date on mount before scheduling", () => {
  const provider = read("../src/components/app-shell/logical-day-provider.tsx");
  assert.match(provider, /setTimeout\(refresh, 0\)/);
});

test("jottings cancels old-date fetches and guards mutation responses", () => {
  const jottings = read("../src/features/jottings/jottings-card.tsx");
  assert.ok(!jottings.includes("useState(() => loadDateDraft"));
  assert.match(jottings, /dateRef/);
  assert.match(jottings, /if \(dateRef\.current !== requestDate\) return/);
  assert.match(jottings, /gateRef\.current\.cancel\(\)/);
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
