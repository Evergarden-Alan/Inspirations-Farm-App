import assert from "node:assert/strict";
import test from "node:test";
import { createFocusTimerState, isFocusOwner, takeOverFocusTimer } from "../src/lib/focus-timer-state.ts";
import { createTaskLocator, parseTasks } from "../src/lib/markdown-utils.ts";

test("another tab must explicitly take over before owning the same session", () => {
  const tasks = parseTasks("- [ ] 任务");
  const state = createFocusTimerState({
    date: "2026-07-01",
    path: "Journal/Daily/2026-07-01.md",
    task: createTaskLocator(tasks[0], tasks),
    sessions: [{ taskLocator: createTaskLocator(tasks[0], tasks), baseDurationSeconds: 0 }],
  }, 1000, "s1", "tab-a");
  assert.equal(isFocusOwner(state, "tab-b"), false);
  const taken = takeOverFocusTimer(state, "tab-b");
  assert.equal(isFocusOwner(taken, "tab-b"), true);
  assert.equal(taken.sessionId, "s1");
});
