import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

if (process.env.RUN_GITHUB_INTEGRATION !== "1") {
  throw new Error("Refusing operations integration without RUN_GITHUB_INTEGRATION=1");
}
if (process.env.TEST_REPO_NAME !== "inspirations-farm-test-vault") {
  throw new Error("Refusing operations integration against a non-test repository");
}
for (const name of ["TEST_GITHUB_PAT", "TEST_REPO_OWNER", "TEST_REPO_NAME"]) {
  if (!process.env[name]) throw new Error(`Missing required test variable: ${name}`);
}
process.env.GITHUB_PAT = process.env.TEST_GITHUB_PAT;
process.env.REPO_OWNER = process.env.TEST_REPO_OWNER;
process.env.REPO_NAME = process.env.TEST_REPO_NAME;
process.env.REPO_BRANCH = process.env.TEST_BRANCH?.replace(/^refs\/heads\//, "") || "main";
process.env.GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";

const { createGraphQLTransport, getRepoIdentity, gitBlobOid, readSnapshot, createCommit, findOperationCommit, GitHeadConflictError } = await import("../src/lib/github-graphql.ts");

const transport = createGraphQLTransport();
const identity = getRepoIdentity();

function dailyContent(date, marker) {
  return `---\ntags:\n  - diary\ndate: ${date}\n---\n# 当日日程\n\n## 今日杂记\n\n- **12:00** S2 integration ${marker}\n`;
}

function base64(text) {
  return Buffer.from(text, "utf8").toString("base64");
}

async function main() {
  const date = process.env.TEST_OPERATION_DATE || "2099-12-31";
  const path = `Journal/Daily/${date}.md`;
  const snapshot = await readSnapshot(transport, identity, { paths: [path] });
  const operationId = randomUUID();
  const existing = snapshot.files.get(path);
  const content = existing
    ? `${existing.text}\n- **12:01** S2 integration ${operationId}\n`
    : dailyContent(date, operationId);
  const receipt = await createCommit(transport, identity, {
    expectedHeadOid: snapshot.headOid,
    operationId,
    summary: `S2 integration ${date}`,
    digest: "d".repeat(64),
    additions: [{ path, contentsBase64: base64(content) }],
    deletions: [],
  });
  const found = await findOperationCommit(transport, identity, operationId);
  assert.equal(found?.commitOid, receipt.commitOid);
  const verified = await readSnapshot(transport, identity, { paths: [path] });
  assert.equal(gitBlobOid(verified.files.get(path).text), gitBlobOid(content));

  const secondDate = "2099-12-30";
  const secondPath = `Journal/Daily/${secondDate}.md`;
  const multiSnapshot = await readSnapshot(transport, identity, { paths: [path, secondPath] });
  const multiOperationId = randomUUID();
  const updatedFirst = `${content}- **12:02** S2 multi ${multiOperationId}\n`;
  const secondExisting = multiSnapshot.files.get(secondPath);
  const updatedSecond = secondExisting
    ? `${secondExisting.text}- **12:02** S2 multi ${multiOperationId}\n`
    : dailyContent(secondDate, multiOperationId);
  const multiReceipt = await createCommit(transport, identity, {
    expectedHeadOid: multiSnapshot.headOid,
    operationId: multiOperationId,
    summary: `S2 multi-file integration ${date}`,
    digest: "e".repeat(64),
    additions: [
      { path, contentsBase64: base64(updatedFirst) },
      { path: secondPath, contentsBase64: base64(updatedSecond) },
    ],
    deletions: [],
  });
  const multiFound = await findOperationCommit(transport, identity, multiOperationId);
  assert.equal(multiFound?.commitOid, multiReceipt.commitOid);
  const multiVerified = await readSnapshot(transport, identity, { paths: [path, secondPath] });
  assert.match(multiVerified.files.get(path).text, new RegExp(multiOperationId));
  assert.match(multiVerified.files.get(secondPath).text, new RegExp(multiOperationId));

  let conflictMapped = false;
  try {
    await createCommit(transport, identity, {
      expectedHeadOid: multiSnapshot.headOid,
      operationId: randomUUID(),
      summary: "S2 stale head conflict",
      digest: "f".repeat(64),
      additions: [{ path, contentsBase64: base64(`${updatedFirst}- **12:03** stale\n`) }],
      deletions: [],
    });
  } catch (error) {
    conflictMapped = error instanceof GitHeadConflictError;
  }
  assert.equal(conflictMapped, true, "stale expectedHeadOid must map to GitHeadConflictError");

  console.log(JSON.stringify({
    ok: true,
    mode: existing ? "append" : "create",
    operationId,
    commitOid: receipt.commitOid,
    date,
    multiFileCommitOid: multiReceipt.commitOid,
    conflictMapped,
    servedSecondPathFrom: secondExisting ? "existing" : "new",
  }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
