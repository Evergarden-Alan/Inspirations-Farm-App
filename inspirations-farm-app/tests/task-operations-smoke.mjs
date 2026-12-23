import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

if (process.env.RUN_GITHUB_INTEGRATION !== "1") {
  throw new Error("Refusing task integration without RUN_GITHUB_INTEGRATION=1");
}
if (process.env.TEST_REPO_NAME !== "inspirations-farm-test-vault") {
  throw new Error("Refusing task integration against a non-test repository");
}
for (const name of ["TEST_GITHUB_PAT", "TEST_REPO_OWNER", "TEST_REPO_NAME"]) {
  if (!process.env[name]) throw new Error(`Missing required test variable: ${name}`);
}
process.env.GITHUB_PAT = process.env.TEST_GITHUB_PAT;
process.env.REPO_OWNER = process.env.TEST_REPO_OWNER;
process.env.REPO_NAME = process.env.TEST_REPO_NAME;
process.env.REPO_BRANCH = process.env.TEST_BRANCH?.replace(/^refs\/heads\//, "") || "main";
process.env.GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";

const { createGraphQLTransport, getRepoIdentity, readSnapshot } = await import("../src/lib/github-graphql.ts");
const { executeOperation } = await import("../src/lib/operation-engine.ts");
const { createTaskLocator, parseTasks } = await import("../src/lib/markdown-utils.ts");

const transport = createGraphQLTransport();
const identity = getRepoIdentity();
const DATE = "2099-12-29";
const PATH = `Journal/Daily/${DATE}.md`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function main() {
  const base = await readSnapshot(transport, identity, { paths: [PATH] });
  const existing = base.files.get(PATH);
  const text = `S3 smoke ${randomUUID().slice(0, 8)}`;
  const addRequest = {
    operationId: randomUUID(),
    kind: "addTask",
    targetDate: DATE,
    targetId: null,
    baseRevision: existing?.oid ?? null,
    payload: { text, priority: "p1" },
  };
  const added = await executeOperation(addRequest);
  assert.equal(added.ok, true);
  assert.equal(added.state, "committed");
  assert.match(added.result.taskId, UUID);
  const content = String(added.result.content);
  assert.match(content, new RegExp(`\\^if-${added.result.taskId}`));

  const duplicate = await executeOperation(addRequest);
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.state, "duplicate");
  assert.equal(duplicate.commitOid, added.commitOid);

  const tasksAfterAdd = parseTasks(content);
  const parent = tasksAfterAdd.find((task) => task.displayText === text);
  assert.ok(parent);
  const addedSub = await executeOperation({
    operationId: randomUUID(),
    kind: "addSubtask",
    targetDate: DATE,
    targetId: null,
    baseRevision: String(added.result.sha),
    payload: { parent: createTaskLocator(parent, tasksAfterAdd), text: `${text} child` },
  });
  assert.equal(addedSub.ok, true);
  assert.equal(addedSub.state, "committed");
  assert.match(addedSub.result.taskId, UUID);
  assert.match(String(addedSub.result.content), new RegExp(`\\^if-${addedSub.result.taskId}`));

  const tasksAfterSub = parseTasks(String(addedSub.result.content));
  const currentParent = tasksAfterSub.find((task) => task.displayText === text);
  assert.ok(currentParent);
  const done = await executeOperation({
    operationId: randomUUID(),
    kind: "setTaskDone",
    targetDate: DATE,
    targetId: null,
    baseRevision: String(addedSub.result.sha),
    payload: { task: createTaskLocator(currentParent, tasksAfterSub), done: true },
  });
  assert.equal(done.ok, true);
  assert.equal(done.state, "committed");
  assert.match(String(done.result.content), /^# 当日日程/m);
  assert.match(String(done.result.content), /- \[x\] .*\^if-/m);

  const verified = await readSnapshot(transport, identity, { paths: [PATH] });
  const finalText = verified.files.get(PATH)?.text ?? "";
  assert.ok(finalText.includes(String(added.result.taskId)));
  assert.ok(finalText.includes(String(addedSub.result.taskId)));
  console.log(JSON.stringify({
    ok: true,
    date: DATE,
    parentTaskId: added.result.taskId,
    childTaskId: addedSub.result.taskId,
    duplicateCommitOid: duplicate.commitOid,
    finalCommitOid: done.commitOid,
  }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
