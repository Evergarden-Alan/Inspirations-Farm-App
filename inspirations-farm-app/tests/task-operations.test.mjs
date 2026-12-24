import assert from "node:assert/strict";
import test from "node:test";
import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { OperationError } from "../src/lib/write-contract.ts";
import { createTaskLocator, parseFrontmatter, parseTasks } from "../src/lib/markdown-utils.ts";

const isoId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id1 = "11111111-1111-4111-8111-111111111111";
const id2 = "22222222-2222-4222-8222-222222222222";
const daily = "# 当日日程\n\n- [ ] 旧任务 #p1\n\n---\n# 本日总结\n\n## 今日杂记\n";
const snap = (text = daily, extraFiles = []) => ({
  headOid: "a".repeat(40),
  files: new Map([
    ["Journal/Daily/2026-07-01.md", { path: "Journal/Daily/2026-07-01.md", oid: gitBlobOid(text), text }],
    ...extraFiles.map((f) => [f.path, { path: f.path, oid: gitBlobOid(f.text), text: f.text }]),
  ]),
  directories: new Map(),
});
const base = (kind, payload, extra = {}) => ({
  operationId: "38a7ac32-800e-4ac3-b328-9610214c2565",
  kind,
  targetDate: "2026-07-01",
  targetId: null,
  baseRevision: gitBlobOid(daily),
  payload,
  ...extra,
});
const decode = (addition) => Buffer.from(addition.contentsBase64, "base64").toString("utf8");
const plan = (kind, snapshot, request, context = { now: new Date("2026-07-01T04:00:00Z"), digest: "d".repeat(64) }) =>
  OPERATION_DEFINITIONS[kind].plan(snapshot, request, context);

test("addTask generates a UUID block ID and inserts a canonical task line", () => {
  const result = plan("addTask", snap(), base("addTask", { text: "新任务", priority: "p1" }));
  const updated = decode(result.additions[0]);
  const added = parseTasks(updated).find((task) => task.displayText === "新任务");
  assert.match(added.taskId, isoId);
  assert.equal(result.result.taskId, added.taskId);
  assert.equal(added.priority, "p1");
  assert.ok(updated.includes(`^if-${added.taskId}`));
});

test("addSubtask assigns IDs to a legacy parent and new child in one plan", () => {
  const content = "# 当日日程\n- [ ] 父任务\n- [ ] 兄弟\n";
  const tasks = parseTasks(content);
  const parent = createTaskLocator(tasks[0], tasks);
  const result = plan(
    "addSubtask",
    snap(content),
    base("addSubtask", { parent, text: "子任务" }, { baseRevision: gitBlobOid(content) }),
  );
  const updated = decode(result.additions[0]);
  const after = parseTasks(updated);
  const parentAfter = after.find((task) => task.displayText === "父任务");
  const child = after.find((task) => task.displayText === "子任务");
  assert.match(parentAfter.taskId, isoId);
  assert.match(child.taskId, isoId);
  assert.equal(child.parentId, parentAfter.id);
  assert.equal(result.result.parentTaskId, parentAfter.taskId);
  assert.equal(result.result.taskId, child.taskId);
});

test("setTaskDone assigns IDs to changed legacy tasks and archives completed linked idea in same plan", () => {
  const content = "[ ] placeholder\n".includes("x") ? "" : "# 当日日程\n- [ ] 父 [[2026-07-01-111111|旧想法]]\n  - [ ] 子\n- [ ] 独立\n";
  const ideaPath = "Inspirations/2026-07-01-111111.md";
  const ideaText = "---\ntype: inspiration\nstatus: active\n---\n# 旧想法\n";
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[0], tasks);
  const result = plan(
    "setTaskDone",
    snap(content, [{ path: ideaPath, text: ideaText }]),
    base("setTaskDone", { task: locator, done: true }, { baseRevision: gitBlobOid(content) }),
    { now: new Date("2026-07-01T04:00:00Z"), digest: "d".repeat(64) },
  );
  const updated = decode(result.additions.find((a) => a.path === "Journal/Daily/2026-07-01.md"));
  const after = parseTasks(updated);
  assert.equal(after[0].done, true);
  assert.equal(after[1].done, true);
  assert.match(after[0].taskId, isoId);
  assert.match(after[1].taskId, isoId);
  const idea = decode(result.additions.find((a) => a.path === ideaPath));
  assert.equal(parseFrontmatter(idea).status, "completed");
  assert.deepEqual(result.result.archivedIdeaIds, ["2026-07-01-111111"]);
});

test("setTaskDone is strict about deleted same-name siblings and idempotent for target value", () => {
  const content = "# 当日日程\n- [ ] 父\n  - [ ] 相同\n  - [ ] 相同\n";
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[2], tasks);
  const deleted = "# 当日日程\n- [ ] 父\n  - [ ] 相同\n";
  assert.throws(
    () => plan("setTaskDone", snap(deleted), base("setTaskDone", { task: locator, done: true }, { baseRevision: gitBlobOid(deleted) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "TASK_NOT_FOUND",
  );
  const doneContent = `# 当日日程\n- [x] 任务 ^if-${id1}\n`;
  const doneTask = parseTasks(doneContent)[0];
  const idempotent = plan(
    "setTaskDone",
    snap(doneContent),
    base("setTaskDone", { task: createTaskLocator(doneTask, [doneTask]), done: true }, { baseRevision: gitBlobOid(doneContent) }),
  );
  assert.equal(idempotent.additions.length, 0);
});

test("duplicate task IDs reject task operations", () => {
  const content = `# 当日日程\n- [ ] A ^if-${id1}\n- [ ] B ^if-${id1}\n`;
  assert.throws(
    () => plan("addTask", snap(content), base("addTask", { text: "C" }, { baseRevision: gitBlobOid(content) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "DUPLICATE_TASK_ID",
  );
});

test("saveFocusSession ignores zero seconds and assigns a legacy task ID on positive write", () => {
  const content = "# 当日日程\n- [ ] 旧任务\n";
  const task = parseTasks(content)[0];
  const locator = createTaskLocator(task, [task]);
  const zero = plan(
    "saveFocusSession",
    snap(content),
    base("saveFocusSession", { sessionId: "s1", sessions: [{ task: locator, baseDurationSeconds: 0, additionalSeconds: 0 }] }, { baseRevision: gitBlobOid(content) }),
  );
  assert.equal(zero.additions.length, 0);
  const positive = plan(
    "saveFocusSession",
    snap(content),
    base("saveFocusSession", { sessionId: "s2", sessions: [{ task: locator, baseDurationSeconds: 0, additionalSeconds: 60 }] }, { baseRevision: gitBlobOid(content) }),
  );
  const updated = decode(positive.additions[0]);
  assert.match(updated, /⏱️1m/);
  assert.match(updated, /\^if-[0-9a-f-]+/);
  assert.equal(positive.result.sessionId, "s2");
});

test("setTaskDone expandPaths includes linked inspiration files", () => {
  const content = `# 当日日程\n- [ ] 任务 [[2026-07-01-111111|想法]]\n`;
  const paths = OPERATION_DEFINITIONS.setTaskDone.expandPaths(
    snap(content),
    base("setTaskDone", { task: createTaskLocator(parseTasks(content)[0], parseTasks(content)), done: true }, { baseRevision: gitBlobOid(content) }),
    { now: new Date() },
  );
  assert.deepEqual(paths, ["Inspirations/2026-07-01-111111.md"]);
});

test("task writes reject reserved markers, malformed IDs and repeated IDs", () => {
  assert.throws(
    () => plan("addTask", snap(), base("addTask", { text: "任务 ^if-11111111-1111-4111-8111-111111111111" })),
    (e) => e instanceof OperationError && e.status === 400 && e.code === "INVALID_TASK_TEXT",
  );
  const malformed = "# 当日日程\n- [ ] A ^if-not-a-uuid\n";
  assert.throws(
    () => plan("addTask", snap(malformed), base("addTask", { text: "B" }, { baseRevision: gitBlobOid(malformed) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "INVALID_TASK_ID",
  );
  const repeated = `# 当日日程\n- [ ] A ^if-${id1} ^if-${id2}\n`;
  assert.throws(
    () => plan("addTask", snap(repeated), base("addTask", { text: "B" }, { baseRevision: gitBlobOid(repeated) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "INVALID_TASK_ID",
  );
});

test("saveFocusSession rejects an id-less locator after the first duplicate sibling disappears", () => {
  const content = "# 当日日程\n- [ ] 父\n  - [ ] 相同\n  - [ ] 相同\n";
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[1], tasks);
  const deletedFirst = "# 当日日程\n- [ ] 父\n  - [ ] 相同\n";
  assert.throws(
    () => plan("saveFocusSession", snap(deletedFirst), base("saveFocusSession", {
      sessionId: "s1",
      sessions: [{ task: locator, baseDurationSeconds: 0, additionalSeconds: 60 }],
    }, { baseRevision: gitBlobOid(deletedFirst) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "TASK_NOT_FOUND",
  );
});

test("addTask accepts Obsidian block references without treating them as definitions", () => {
  const referenceOnly = `# 当日日程\n- [ ] 旧任务 [[2026-08-10#^if-${id1}|原任务]]\n`;
  const first = plan(
    "addTask",
    snap(referenceOnly),
    base("addTask", { text: "新任务" }, { baseRevision: gitBlobOid(referenceOnly) }),
  );
  const updatedFirst = decode(first.additions[0]);
  assert.ok(updatedFirst.includes(`[[2026-08-10#^if-${id1}|原任务]]`));
  const tasksFirst = parseTasks(updatedFirst);
  assert.equal(tasksFirst.find((task) => task.displayText.includes("旧任务"))?.taskId, null);
  assert.match(tasksFirst.find((task) => task.displayText === "新任务")?.taskId, isoId);

  const referenceAndOwn = `# 当日日程\n- [ ] 任务 [[2026-08-10#^if-${id1}|引用]] ^if-${id2}\n`;
  const second = plan(
    "addTask",
    snap(referenceAndOwn),
    base("addTask", { text: "第二任务" }, { baseRevision: gitBlobOid(referenceAndOwn) }),
  );
  const updatedSecond = decode(second.additions[0]);
  const tasksSecond = parseTasks(updatedSecond);
  assert.equal(tasksSecond.find((task) => task.displayText.includes("引用"))?.taskId, id2);
  assert.match(tasksSecond.find((task) => task.displayText === "第二任务")?.taskId, isoId);
});

test("addTask allows a reference to an ID that also has a definition elsewhere in the same file", () => {
  const content = `# 当日日程\n- [ ] 定义任务 ^if-${id1}\n- [ ] 引用任务 [[2026-08-10#^if-${id1}|原任务]]\n`;
  const result = plan(
    "addTask",
    snap(content),
    base("addTask", { text: "第三任务" }, { baseRevision: gitBlobOid(content) }),
  );
  const updated = decode(result.additions[0]);
  assert.match(updated, new RegExp(`- \\[ \\] 定义任务 \\^if-${id1}`));
  assert.ok(updated.includes(`[[2026-08-10#^if-${id1}|原任务]]`));
});

test("addTask text may contain a wiki block reference while still adding its own definition", () => {
  const result = plan(
    "addTask",
    snap(),
    base("addTask", { text: `参考 [[2026-08-10#^if-${id1}|原任务]]` }),
  );
  const updated = decode(result.additions[0]);
  assert.ok(updated.includes(`[[2026-08-10#^if-${id1}|原任务]]`));
  const added = parseTasks(updated).find((task) => task.displayText.includes("参考"));
  assert.match(added.taskId, isoId);
});


const scoped = '# 近期计划\n- [ ] 同名\n\n---\n\n# 当日日程\n- [ ] 同名\n\n---\n\n# 本日总结\n- [ ] 同名\n';
for (const index of [0,2]) test(`拒绝修改区外任务 ${index}`,()=>{
  const tasks=parseTasks(scoped);
  const request=base('setTaskDone',{task:createTaskLocator(tasks[index],tasks),done:true},
                     {baseRevision:gitBlobOid(scoped)});
  assert.throws(()=>plan('setTaskDone',snap(scoped),request), e=>e.code==='TASK_OUTSIDE_SCHEDULE');
});

test("结构歧义拒绝任务写入，且保留已删除目标 no-op", () => {
  const duplicateHeading = '# 当日日程\n- [ ] 甲\n\n# 当日日程\n- [ ] 乙\n';
  const tasks = parseTasks(duplicateHeading);
  assert.throws(
    () => plan("addTask", snap(duplicateHeading), base("addTask", { text: "新任务" }, { baseRevision: gitBlobOid(duplicateHeading) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "DAILY_SECTION_INVALID",
  );
  const missingHeading = '# 近期计划\n- [ ] 无日程\n';
  assert.throws(
    () => plan("addTask", snap(missingHeading), base("addTask", { text: "新任务" }, { baseRevision: gitBlobOid(missingHeading) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "DAILY_SECTION_INVALID",
  );
  const inSection = "# 当日日程\n- [ ] 甲\n";
  const locator = createTaskLocator(parseTasks(inSection)[0], parseTasks(inSection));
  assert.throws(
    () => plan("setTaskDone", snap(scoped), base("setTaskDone", { task: locator, done: true }, { baseRevision: gitBlobOid(scoped) })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "TASK_NOT_FOUND",
  );
  const deleted = plan("deleteTask", snap(scoped), base("deleteTask", { task: locator }, { baseRevision: gitBlobOid(scoped) }));
  assert.equal(deleted.additions.length, 0);
  assert.equal(deleted.result.alreadyDeleted, true);
});

test("日程内更新保留前后原文且新任务插在首个子标题前", () => {
  const content = '# 近期计划\n- [ ] 计划\n\n---\n\n# 当日日程\n- [ ] 甲 #p1\n\n## 上午\n- [ ] 乙\n\n---\n\n# 本日总结\n- [ ] 总结\n';
  const result = plan("addTask", snap(content), base("addTask", { text: "新任务" }, { baseRevision: gitBlobOid(content) }));
  const updated = decode(result.additions[0]);
  const lines = updated.split("\n");
  const added = lines.findIndex((line) => line.includes("新任务"));
  const subheading = lines.indexOf("## 上午");
  assert.ok(added > lines.indexOf("# 当日日程") && added < subheading);
  assert.ok(updated.startsWith("# 近期计划\n- [ ] 计划\n\n---\n\n# 当日日程\n"));
  assert.ok(updated.endsWith("---\n\n# 本日总结\n- [ ] 总结\n"));
  const tasks = parseTasks(updated);
  const locator = createTaskLocator(tasks.find((task) => task.displayText === "甲"), tasks);
  const done = plan("setTaskDone", snap(updated), base("setTaskDone", { task: locator, done: true }, { baseRevision: gitBlobOid(updated) }));
  const doneText = decode(done.additions[0]);
  assert.match(doneText, /- \[x\] 甲/);
  assert.match(doneText, /- \[ \] 乙/);
  assert.match(doneText, /- \[ \] 计划/);
  assert.match(doneText, /- \[ \] 总结/);
});
