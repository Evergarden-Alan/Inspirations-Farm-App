import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { cascadeSetAtLine, deleteTaskSubtreeAtLine } from "../src/lib/cascade.ts";
import { insertSubtaskLine, parseTasks } from "../src/lib/markdown-utils.ts";

const fixture = (name) => readFileSync(new URL(`./fixtures/security/${name}`, import.meta.url), "utf8");

test("deleting a task removes a nested fenced code block completely", () => {
  const out = deleteTaskSubtreeAtLine(fixture("fenced-task.md"), 0);
  assert.equal(out, "- [ ] sibling\n");
});

test("mixed tab/space indentation inserts a subtask under the requested parent", () => {
  const content = fixture("mixed-indent.md");
  const tasks = parseTasks(content);
  const parent = tasks.find((task) => task.displayText === "parent");
  const updated = insertSubtaskLine(content, parent, "child");
  const updatedTasks = parseTasks(updated);
  const child = updatedTasks.find((task) => task.displayText === "child");
  const parentAfter = updatedTasks.find((task) => task.displayText === "parent");
  assert.equal(child.parentId, parentAfter.id);
});

test("deleting the last child recomputes a done grandparent", () => {
  const content = "- [ ] grandparent\n  - [x] parent\n    - [x] child";
  const out = deleteTaskSubtreeAtLine(content, 2);
  assert.equal(out, "- [x] grandparent\n  - [x] parent");
});

test("cascade toggle updates grandparent when parent state changes", () => {
  const content = "- [ ] grandparent\n  - [ ] parent\n    - [ ] child";
  const out = cascadeSetAtLine(content, 2, true);
  assert.equal(out, "- [x] grandparent\n  - [x] parent\n    - [x] child");
});

test("ancestor recomputation never crosses a section boundary", () => {
  const content = [
    "# 近期计划",
    "- [ ] oldparent",
    "  - [x] oldchild",
    "# 当日日程",
    "  - [ ] current",
  ].join("\n");
  const out = cascadeSetAtLine(content, 4, true);
  assert.match(out, /# 近期计划\n- \[ \] oldparent\n  - \[x\] oldchild/);
  assert.match(out, /# 当日日程\n  - \[x\] current/);
});

test("subtask insertion skips a nested code fence and stays inside parent", () => {
  const content = [
    "- [ ] parent",
    "\t- [ ] child",
    "\t  ```",
    "\t  code",
    "\t  ```",
    "\t  - [ ] after",
    "- [ ] sibling",
  ].join("\n");
  const tasks = parseTasks(content);
  const out = insertSubtaskLine(content, tasks[0], "new");
  const after = parseTasks(out);
  const parent = after.find((task) => task.displayText === "parent");
  const newTask = after.find((task) => task.displayText === "new");
  const later = after.find((task) => task.displayText === "after");
  assert.equal(newTask.parentId, parent.id);
  assert.equal(later.parentId, after.find((task) => task.displayText === "child").id);
  assert.ok(out.indexOf("\t  - [ ] after") < out.indexOf("\t- [ ] new"));
});
