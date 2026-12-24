import test from "node:test";
import assert from "node:assert/strict";

import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { createTaskLocator, parseFrontmatter, parseTasks } from "../src/lib/markdown-utils.ts";
import { OperationError } from "../src/lib/write-contract.ts";

const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const now = new Date("2026-07-01T04:00:00Z");

function file(path, text) {
  return { path, oid: gitBlobOid(text), text };
}
function snapshot(files = [], directories = []) {
  return {
    headOid: "f".repeat(40),
    files: new Map(files.map((f) => [f.path, f])),
    directories: new Map(Object.entries(directories)),
  };
}
function dailyText(extra = "") {
  return `---\ntags:\n  - diary\ndate: 2026-07-01\n---\n# 当日日程\n\n${extra}\n## 今日杂记\n`;
}
function request(overrides = {}) {
  return { operationId: opId, kind: "addNote", targetDate: "2026-07-01", targetId: null, baseRevision: null, payload: {}, ...overrides };
}
function plan(kind, snap, req) {
  return OPERATION_DEFINITIONS[kind].plan(snap, req, { now, digest: "d".repeat(64) });
}

test("createDaily builds from template and rejects existing day", () => {
  const template = "---\ndate: {{date}}\n---\n# 当日日程\n%%TODO_PLACEHOLDER%%\n## 今日杂记\n";
  const snap = snapshot([file("Templates/Diary_Template.md", template)]);
  const result = plan("createDaily", snap, request({ kind: "createDaily", payload: {} }));
  assert.equal(result.additions[0].path, "Journal/Daily/2026-07-01.md");
  const text = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(text, /date: 2026-07-01/);
  assert.ok(!text.includes("%%TODO_PLACEHOLDER%%"));
  assert.throws(
    () => plan("createDaily", snapshot([file("Journal/Daily/2026-07-01.md", dailyText())]), request({ kind: "createDaily", payload: {} })),
    (e) => e instanceof OperationError && e.status === 409,
  );
});

test("addNote requires baseRevision for an existing journal and appends Beijing HH:mm note", () => {
  const content = dailyText();
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", content)]);
  const base = request({ kind: "addNote", baseRevision: gitBlobOid(content), payload: { content: "一条杂记" } });
  const result = plan("addNote", snap, base);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(updated, /- \*\*\d{2}:\d{2}\*\* 一条杂记/);
  assert.equal(result.result.sha, gitBlobOid(updated));
  assert.throws(
    () => plan("addNote", snap, request({ kind: "addNote", baseRevision: null, payload: { content: "x" } })),
    (e) => e instanceof OperationError && e.status === 400,
  );
  assert.throws(
    () => plan("addNote", snap, request({ kind: "addNote", baseRevision: "a".repeat(40), payload: { content: "x" } })),
    (e) => e instanceof OperationError && e.status === 409,
  );
});

test("pushIdeaToDaily uses snapshot title, sanitizes wiki alias and rejects duplicates", () => {
  const ideaPath = "Inspirations/2026-07-01-123456.md";
  const idea = file(ideaPath, "---\ntype: inspiration\nstatus: active\n---\n# Bad title | x]] y\n\nbody");
  const daily = file("Journal/Daily/2026-07-01.md", dailyText());
  const snap = snapshot([idea, daily]);
  const req = request({
    kind: "pushIdeaToDaily",
    targetId: "2026-07-01-123456",
    baseRevision: gitBlobOid(daily.text),
    payload: { ideaId: "2026-07-01-123456" },
  });
  const result = plan("pushIdeaToDaily", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.ok(updated.includes("[[2026-07-01-123456|Bad title ｜ x] ] y]]"));
  assert.throws(
    () => plan("pushIdeaToDaily", snapshot([idea, file("Journal/Daily/2026-07-01.md", updated)]), request({ kind: "pushIdeaToDaily", targetId: "2026-07-01-123456", baseRevision: gitBlobOid(updated), payload: { ideaId: "2026-07-01-123456" } })),
    (e) => e instanceof OperationError && e.status === 409,
  );
  const noDaily = plan("pushIdeaToDaily", snapshot([idea]), request({ kind: "pushIdeaToDaily", targetId: "2026-07-01-123456", baseRevision: null, payload: { ideaId: "2026-07-01-123456" } }));
  assert.equal(noDaily.additions[0].path, "Journal/Daily/2026-07-01.md");
});

test("updateDaily archives newly completed linked ideas in the same additions", () => {
  const ideaA = "Inspirations/2026-07-01-111111.md";
  const ideaB = "Inspirations/2026-07-01-222222.md";
  const daily = dailyText("- [ ] [[2026-07-01-111111|A]]\n- [ ] [[2026-07-01-222222|B]]\n- [x] [[2026-07-01-333333|C]]");
  const snap = snapshot([
    file("Journal/Daily/2026-07-01.md", daily),
    file(ideaA, "---\nstatus: active\n---\n# A"),
    file(ideaB, "---\nstatus: completed\n---\n# B"),
  ]);
  const updated = daily.replace("- [ ] [[2026-07-01-111111|A]]", "- [x] [[2026-07-01-111111|A]]");
  const req = request({
    kind: "updateDaily",
    baseRevision: gitBlobOid(daily),
    payload: { content: updated },
  });
  assert.deepEqual(
    OPERATION_DEFINITIONS.updateDaily.expandPaths(snap, req, { now }).sort(),
    [ideaA],
  );
  const result = plan("updateDaily", snap, req);
  assert.equal(result.additions.length, 2);
  const ideaResult = result.additions.find((a) => a.path === ideaA);
  const ideaText = Buffer.from(ideaResult.contentsBase64, "base64").toString("utf8");
  assert.equal(parseFrontmatter(ideaText).status, "completed");
  assert.deepEqual(result.result.archivedIdeaIds, ["2026-07-01-111111"]);
  assert.equal(result.additions.some((a) => a.path === ideaB), false);
});

test("deleteTask deletes subtree once and reports alreadyDeleted as no-op", () => {
  const content = dailyText("- [ ] parent\n  - [ ] child\n- [ ] sibling");
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", content)]);
  const tasks = parseTasks(content);
  const parent = tasks.find((t) => t.text === "parent");
  const req = request({
    kind: "deleteTask",
    baseRevision: gitBlobOid(content),
    payload: { task: { lineNumber: parent.lineNumber, text: parent.text, indent: parent.indent, parentText: null } },
  });
  const result = plan("deleteTask", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.ok(!updated.includes("parent"));
  assert.ok(!updated.includes("child"));
  assert.ok(updated.includes("sibling"));
  const already = plan("deleteTask", snap, { ...req, payload: { task: { lineNumber: 999, text: "gone", indent: "", parentText: null } } });
  assert.equal(already.additions.length, 0);
  assert.equal(already.result.alreadyDeleted, true);
});

test("saveFocusSession applies durations and maps conflicts to 409", () => {
  const content = dailyText("- [ ] read");
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", content)]);
  const task = parseTasks(content)[0];
  const locator = { lineNumber: task.lineNumber, text: task.text, indent: task.indent, parentText: null };
  const req = request({
    kind: "saveFocusSession",
    baseRevision: gitBlobOid(content),
    payload: { sessionId: "session-1", sessions: [{ task: locator, baseDurationSeconds: 0, additionalSeconds: 60 }] },
  });
  const result = plan("saveFocusSession", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(updated, /⏱️1m/);
  assert.throws(
    () => plan("saveFocusSession", snap, { ...req, payload: { sessionId: "session-1", sessions: [{ task: locator, baseDurationSeconds: 30, additionalSeconds: 60 }] } }),
    (e) => e instanceof OperationError && e.status === 409,
  );
});


test("pushIdeaToDaily assigns a unique task ID, preserves the wiki link, and archives on completion", () => {
  const isoId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ideaPath = "Inspirations/2026-07-01-123456.md";
  const idea = file(ideaPath, "---\ntype: inspiration\nstatus: active\n---\n# 新想法\n");
  const daily = file("Journal/Daily/2026-07-01.md", dailyText());
  const snap = snapshot([idea, daily]);
  const pushReq = request({
    kind: "pushIdeaToDaily",
    targetId: "2026-07-01-123456",
    baseRevision: gitBlobOid(daily.text),
    payload: { ideaId: "2026-07-01-123456" },
  });
  const pushed = plan("pushIdeaToDaily", snap, pushReq);
  const updated = Buffer.from(pushed.additions[0].contentsBase64, "base64").toString("utf8");
  assert.ok(updated.includes("[[2026-07-01-123456|新想法]]"));
  const task = parseTasks(updated).find((candidate) => candidate.sourceIdeaId === "2026-07-01-123456");
  assert.ok(task);
  assert.match(task.taskId, isoId);
  assert.equal(pushed.result.taskId, task.taskId);
  assert.ok(updated.includes(`^if-${task.taskId}`));

  const updatedDaily = file("Journal/Daily/2026-07-01.md", updated);
  assert.throws(
    () => plan("pushIdeaToDaily", snapshot([idea, updatedDaily]), {
      ...pushReq,
      baseRevision: gitBlobOid(updated),
    }),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "DUPLICATE_IDEA",
  );

  const locator = createTaskLocator(task, parseTasks(updated));
  const done = plan("setTaskDone", snapshot([idea, updatedDaily]), request({
    kind: "setTaskDone",
    baseRevision: gitBlobOid(updated),
    payload: { task: locator, done: true },
  }));
  const dailyAddition = done.additions.find((addition) => addition.path === "Journal/Daily/2026-07-01.md");
  const ideaAddition = done.additions.find((addition) => addition.path === ideaPath);
  assert.ok(dailyAddition);
  assert.ok(ideaAddition);
  const doneText = Buffer.from(dailyAddition.contentsBase64, "base64").toString("utf8");
  assert.equal(parseTasks(doneText).find((candidate) => candidate.taskId === task.taskId)?.done, true);
  assert.equal(parseFrontmatter(Buffer.from(ideaAddition.contentsBase64, "base64").toString("utf8")).status, "completed");
  assert.deepEqual(done.result.archivedIdeaIds, ["2026-07-01-123456"]);
});

test("pushIdeaToDaily and updateDaily validate task block references and definitions", () => {
  const ideaPath = "Inspirations/2026-07-01-123456.md";
  const idea = file(ideaPath, "---\ntype: inspiration\nstatus: active\n---\n# 想法\n");
  const refDaily = file(
    "Journal/Daily/2026-07-01.md",
    dailyText(`- [ ] 引用 [[2026-08-10#^if-22222222-2222-4222-8222-222222222222|原任务]] ^if-11111111-1111-4111-8111-111111111111`),
  );
  const pushed = plan("pushIdeaToDaily", snapshot([idea, refDaily]), request({
    kind: "pushIdeaToDaily",
    targetId: "2026-07-01-123456",
    baseRevision: gitBlobOid(refDaily.text),
    payload: { ideaId: "2026-07-01-123456" },
  }));
  assert.equal(pushed.additions.length, 1);

  const invalid = dailyText("- [ ] 坏任务 ^if-not-a-uuid");
  assert.throws(
    () => plan("updateDaily", snapshot([file("Journal/Daily/2026-07-01.md", invalid)]), request({
      kind: "updateDaily",
      baseRevision: gitBlobOid(invalid),
      payload: { content: invalid.replace("坏任务", "仍然坏") },
    })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "INVALID_TASK_ID",
  );
  assert.throws(
    () => plan("pushIdeaToDaily", snapshot([idea, file("Journal/Daily/2026-07-01.md", invalid)]), request({
      kind: "pushIdeaToDaily",
      targetId: "2026-07-01-123456",
      baseRevision: gitBlobOid(invalid),
      payload: { ideaId: "2026-07-01-123456" },
    })),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "INVALID_TASK_ID",
  );
});
