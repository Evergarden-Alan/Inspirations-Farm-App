import test from "node:test";
import assert from "node:assert/strict";

import {
  GitHeadConflictError,
  createGraphQLTransport,
  createCommit,
  findOperationCommit,
  gitBlobOid,
  readSnapshot,
} from "../src/lib/github-graphql.ts";

const identity = { owner: "Evergarden-Alan", repo: "inspirations-farm-test-vault", branch: "main" };

function fakeTransport(handler) {
  const calls = [];
  return {
    calls,
    async query(query, variables) {
      calls.push({ query, variables });
      return handler(query, variables);
    },
  };
}

test("gitBlobOid matches Git object SHA-1", () => {
  assert.equal(gitBlobOid("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
  assert.equal(gitBlobOid(""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
});

test("readSnapshot returns verified files and directory entries", async () => {
  const text = "# Render fixture\n";
  const oid = gitBlobOid(text);
  const transport = fakeTransport(() => ({
    repository: {
      ref: { target: { oid: "a".repeat(40) } },
      p0: { oid, text, isBinary: false },
      d0: { entries: [{ name: "old.png", type: "blob" }, { name: "Assets", type: "tree" }] },
    },
  }));
  const snapshot = await readSnapshot(transport, identity, {
    paths: ["Inspirations/2026-01-01-000000.md"],
    directories: ["Assets/Sources"],
  });
  assert.equal(snapshot.headOid, "a".repeat(40));
  assert.equal(snapshot.files.get("Inspirations/2026-01-01-000000.md").text, text);
  assert.deepEqual(snapshot.directories.get("Assets/Sources"), ["old.png", "Assets"]);
  assert.match(transport.calls[0].variables.expr0, /^main:Inspirations\/2026-01-01-000000\.md$/);
  assert.match(transport.calls[0].variables.dirExpr0, /^main:Assets\/Sources$/);
});

test("readSnapshot rejects blob OID/content mismatch and missing branch", async () => {
  const transport = fakeTransport(() => ({
    repository: {
      ref: { target: { oid: "a".repeat(40) } },
      p0: { oid: "b".repeat(40), text: "tampered", isBinary: false },
    },
  }));
  await assert.rejects(
    () => readSnapshot(transport, identity, { paths: ["Inspirations/2026-01-01-000000.md"] }),
    (error) => error.name === "SnapshotMismatchError",
  );
  const missing = fakeTransport(() => ({ repository: { ref: null } }));
  await assert.rejects(
    () => readSnapshot(missing, identity, { paths: [] }),
    (error) => error.status === 503 && error.code === "BRANCH_NOT_FOUND",
  );
});

test("createCommit sends expectedHeadOid, operationId and digest trailer", async () => {
  const transport = fakeTransport(() => ({
    createCommitOnBranch: { commit: { oid: "c".repeat(40), url: "https://github.test/commit/c" } },
  }));
  const receipt = await createCommit(transport, identity, {
    expectedHeadOid: "a".repeat(40),
    operationId: "38a7ac32-800e-4ac3-b328-9610214c2565",
    summary: "Add note",
    digest: "d".repeat(64),
    additions: [{ path: "Journal/Daily/2026-07-01.md", contentsBase64: "eA==" }],
    deletions: [{ path: "Inspirations/2026-07-01-123456.md" }],
  });
  assert.equal(receipt.commitOid, "c".repeat(40));
  const input = transport.calls[0].variables.input;
  assert.equal(input.expectedHeadOid, "a".repeat(40));
  assert.equal(input.clientMutationId, "38a7ac32-800e-4ac3-b328-9610214c2565");
  assert.equal(input.message.body, "Inspirations-Farm-Operation: 38a7ac32-800e-4ac3-b328-9610214c2565\nInspirations-Farm-Digest: " + "d".repeat(64));
  assert.deepEqual(input.fileChanges, {
    additions: [{ path: "Journal/Daily/2026-07-01.md", contents: "eA==" }],
    deletions: [{ path: "Inspirations/2026-07-01-123456.md" }],
  });
});

test("createCommit maps expectedHeadOid errors to GitHeadConflictError", async () => {
  const transport = {
    async query() {
      throw new GitHeadConflictError("Expected branch to point to old oid");
    },
  };
  await assert.rejects(
    () => createCommit(transport, identity, {
      expectedHeadOid: "a".repeat(40), operationId: "id", summary: "x", digest: "d",
      additions: [], deletions: [],
    }),
    (error) => error instanceof GitHeadConflictError,
  );
});

test("findOperationCommit locates operationId and digest in recent commits", async () => {
  const transport = fakeTransport(() => ({
    repository: {
      ref: {
        target: {
          history: {
            nodes: [
              { oid: "b".repeat(40), url: "https://github.test/b", messageBody: "other" },
              {
                oid: "c".repeat(40),
                url: "https://github.test/c",
                messageBody: "Inspirations-Farm-Operation: op-1\nInspirations-Farm-Digest: " + "d".repeat(64),
              },
            ],
          },
        },
      },
    },
  }));
  const found = await findOperationCommit(transport, identity, "op-1");
  assert.deepEqual(found, {
    commitOid: "c".repeat(40),
    commitUrl: "https://github.test/c",
    operationId: "op-1",
    digest: "d".repeat(64),
  });
  const none = await findOperationCommit(transport, identity, "missing");
  assert.equal(none, null);
});

test("GraphQL transport maps real GitHub expected-branch error to GitHeadConflictError", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    errors: [{ message: 'Expected branch to point to "0444ffa872684161673dee1a4fabf0bbd5c2c8fa" but it did not.  Pull and try again.' }],
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const transport = createGraphQLTransport({ GITHUB_PAT: "test-token" });
    await assert.rejects(
      () => transport.query("mutation { x }", {}),
      (error) => error instanceof GitHeadConflictError,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
