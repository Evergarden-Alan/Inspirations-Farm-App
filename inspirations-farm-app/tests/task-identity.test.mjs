import assert from "node:assert/strict";
import test from "node:test";
import {
  appendTaskIdAtLine,
  assertUniqueTaskIds,
  createTaskLocator,
  DuplicateTaskIdError,
  locateTask,
  parseTasks,
  setTaskFocusDurationAtLine,
} from "../src/lib/markdown-utils.ts";

const id1 = "11111111-1111-4111-8111-111111111111";
const id2 = "22222222-2222-4222-8222-222222222222";

test("block IDs are parsed out of display text and preserved on metadata edits", () => {
  const content = `- [ ] 买牛奶 ⏱️25m #p1 ^if-${id1}`;
  const [task] = parseTasks(content);
  assert.equal(task.taskId, id1);
  assert.equal(task.displayText, "买牛奶");
  assert.equal(task.priority, "p1");
  assert.equal(task.focusDuration, "25m");
  assert.equal(setTaskFocusDurationAtLine(content, 0, "30m"), `- [ ] 买牛奶 ⏱️30m #p1 ^if-${id1}`);
});

test("duplicate task IDs are rejected for writes", () => {
  const tasks = parseTasks(`- [ ] A ^if-${id1}\n- [ ] B ^if-${id1}`);
  assert.throws(() => assertUniqueTaskIds(tasks), DuplicateTaskIdError);
});

test("legacy locator never falls back to a same-name sibling after target disappears", () => {
  for (const targetIndex of [1, 2]) {
    const content = "- [ ] 父\n  - [ ] 相同\n  - [ ] 相同";
    const tasks = parseTasks(content);
    const locator = createTaskLocator(tasks[targetIndex], tasks);
    const shifted = parseTasks("- [ ] 父\n  - [ ] 相同");
    assert.equal(locateTask(shifted, locator), undefined);
  }
});

test("taskId locator ignores line moves and rejects duplicates", () => {
  const content = `- [ ] A ^if-${id1}\n- [ ] B ^if-${id2}`;
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[1], tasks);
  const moved = parseTasks(`- [ ] new\n${content}`);
  assert.equal(locateTask(moved, locator)?.displayText, "B");
  assert.equal(locateTask(parseTasks(`- [ ] A ^if-${id1}\n- [ ] A2 ^if-${id1}`), locator), undefined);
});

test("appendTaskIdAtLine preserves all existing task metadata", () => {
  const out = appendTaskIdAtLine("- [ ] 任务 #p1", 0, id1);
  assert.equal(out, `- [ ] 任务 #p1 ^if-${id1}`);
  assert.equal(parseTasks(out)[0].taskId, id1);
});
