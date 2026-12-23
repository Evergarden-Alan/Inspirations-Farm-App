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
