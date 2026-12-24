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

test("task block ID semantics shared with Hermes distinguish references from definitions", async () => {
  const { readFileSync } = await import("node:fs");
  const {
    hasTaskIdDefinitionMarker,
    isValidTaskIdDefinition,
  } = await import("../src/lib/markdown-utils.ts");
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/task-id-semantics.json", import.meta.url), "utf8")
  );
  for (const testCase of fixture.cases) {
    assert.equal(
      isValidTaskIdDefinition(testCase.line, testCase.taskId),
      testCase.valid,
      testCase.name
    );
    if (testCase.valid) {
      const parsed = parseTasks(testCase.line)[0];
      assert.equal(parsed?.taskId ?? null, testCase.taskId, testCase.name);
    }
  }
  assert.equal(
    hasTaskIdDefinitionMarker("- [ ] 引用 [[2026-08-10#^if-fa6d39d1-37af-4817-bfc3-d34f88515e19|原任务]]"),
    false
  );
  assert.equal(hasTaskIdDefinitionMarker("- [ ] 任务 ^if-fa6d39d1-37af-4817-bfc3-d34f88515e19"), true);
});
