import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("github data layer has no legacy Contents writes", () => {
  const github = read("../src/lib/github.ts");
  for (const forbidden of [
    'method: "PUT"',
    'method: "DELETE"',
    "createInspiration",
    "createBinaryFile",
    "deleteFile",
    "updateFileStatus",
    "archiveInspiration",
    "syncIdeasState",
    "appendInspirationPatch",
    "createDailyJournal",
    "updateDailyJournal",
    "modifyDailyJournal",
    "withConflictRetry",
  ]) {
    assert.ok(!github.includes(forbidden), `github.ts still contains ${forbidden}`);
  }
  assert.match(github, /export async function listInspirationsWithContent/);
  assert.match(github, /export async function getDailyJournal/);
});

test("github client no longer exposes write/retry helpers", () => {
  const client = read("../src/lib/github-client.ts");
  assert.ok(!client.includes("withConflictRetry"));
  assert.ok(!client.includes("export function encodeBase64"));
  assert.ok(!client.includes("export function encodeBase64Bytes"));
});

test("all production writes go through operation-engine and createCommit", () => {
  const definitions = read("../src/lib/operation-definitions.ts");
  assert.match(definitions, /OPERATION_DEFINITIONS/);
  const routes = read("../src/app/api/operations/route.ts");
  assert.match(routes, /executeOperation/);
  const graphql = read("../src/lib/github-graphql.ts");
  assert.match(graphql, /createCommitOnBranch/);
  assert.ok(!graphql.includes("/contents/"));
});
