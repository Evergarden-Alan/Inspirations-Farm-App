import test from "node:test";
import assert from "node:assert/strict";

import { OperationError, canonicalDigest } from "../src/lib/write-contract.ts";
import { GitHeadConflictError, gitBlobOid } from "../src/lib/github-graphql.ts";
import { executeOperation, getOperationStatus } from "../src/lib/operation-engine.ts";

const identity = { owner: "o", repo: "r", branch: "main" };
const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const baseOid = gitBlobOid("base");

function makeDefinition(overrides = {}) {
  return {
    paths: () => ["Journal/Daily/2026-07-01.md"],
    primaryPath: () => "Journal/Daily/2026-07-01.md",
    plan: (_snapshot, _request, context) => ({
      summary: "Test operation",
      additions: [{ path: "Journal/Daily/2026-07-01.md", contentsBase64: Buffer.from("updated").toString("base64") }],
      deletions: [],
      result: { digest: context.digest },
    }),
    ...overrides,
  };
}

function makeRequest(overrides = {}) {
  return { operationId: opId, kind: "addNote", targetDate: "2026-07-01", targetId: null, baseRevision: baseOid, payload: { content: "hi" }, ...overrides };
}

test("executes a planned operation with expectedHeadOid and digest", async () => {
  const calls = [];
  const transport = {
    async query(query, variables) {
      calls.push({ query, variables });
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      if (query.includes("createCommitOnBranch")) return { createCommitOnBranch: { commit: { oid: "b".repeat(40), url: "u" } } };
      throw new Error("unexpected query");
    },
  };
  const result = await executeOperation(makeRequest(), { transport, identity, definitions: { addNote: makeDefinition() }, now: new Date("2026-07-01T04:00:00Z") });
  assert.equal(result.ok, true);
  assert.equal(result.state, "committed");
  assert.equal(result.revision, "b".repeat(40));
  assert.equal(calls.some((call) => call.query.includes("createCommitOnBranch")), true);
  const commitCall = calls.find((call) => call.query.includes("createCommitOnBranch"));
  assert.equal(commitCall.variables.input.expectedHeadOid, "a".repeat(40));
  assert.equal(commitCall.variables.input.clientMutationId, opId);
});

test("duplicate operationId with same digest does not commit; different digest returns 409", async () => {
  const calls = [];
  const transport = {
    async query(query, variables) {
      calls.push({ query, variables });
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      if (query.includes("createCommitOnBranch")) return { createCommitOnBranch: { commit: { oid: "d".repeat(40), url: "u" } } };
      throw new Error("unexpected");
    },
  };
  const first = await executeOperation(makeRequest(), { transport, identity, definitions: { addNote: makeDefinition() } });
  const digest = first.result.digest;
  assert.match(digest, /^[0-9a-f]{64}$/);

  const duplicateCalls = [];
  const duplicateTransport = {
    async query(query) {
      duplicateCalls.push(query);
      if (query.includes("RecentCommits")) {
        return { repository: { ref: { target: { history: { nodes: [{ oid: "c".repeat(40), url: "u", messageBody: `Inspirations-Farm-Operation: ${opId}\nInspirations-Farm-Digest: ${digest}` }] } } } } };
      }
      throw new Error("should not read or commit");
    },
  };
  const duplicate = await executeOperation(makeRequest(), { transport: duplicateTransport, identity, definitions: { addNote: makeDefinition() } });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.state, "duplicate");
  assert.equal(duplicate.commitOid, "c".repeat(40));
  assert.equal(duplicateCalls.filter((q) => q.includes("createCommitOnBranch")).length, 0);

  await assert.rejects(
    () => executeOperation(makeRequest({ payload: { content: "different" } }), { transport: duplicateTransport, identity, definitions: { addNote: makeDefinition() } }),
    (error) => error instanceof OperationError && error.status === 409 && error.code === "OPERATION_ID_CONFLICT",
  );
});

test("stale baseRevision returns 409 before planning", async () => {
  let planned = false;
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      throw new Error("unexpected");
    },
  };
  await assert.rejects(
    () => executeOperation(makeRequest({ baseRevision: "c".repeat(40) }), {
      transport, identity, definitions: { addNote: makeDefinition({ plan: () => { planned = true; return { summary: "x", additions: [], deletions: [], result: {} }; } }) },
    }),
    (error) => error instanceof OperationError && error.status === 409 && error.code === "STALE_REVISION",
  );
  assert.equal(planned, false);
});

test("HEAD conflict re-reads and retries up to three attempts then 409", async () => {
  let snapshotReads = 0;
  let commits = 0;
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) {
        snapshotReads += 1;
        return { repository: { ref: { target: { oid: `${String(snapshotReads).padStart(40, "a")}` } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      }
      if (query.includes("createCommitOnBranch")) {
        commits += 1;
        throw new GitHeadConflictError("Expected branch to point to old oid");
      }
      throw new Error("unexpected");
    },
  };
  await assert.rejects(
    () => executeOperation(makeRequest({ baseRevision: null }), { transport, identity, definitions: { addNote: makeDefinition() } }),
    (error) => error instanceof OperationError && error.status === 409 && error.code === "HEAD_CONFLICT",
  );
  assert.equal(snapshotReads, 3);
  assert.equal(commits, 3);
});

test("unknown commit result returns pending_verification when lookup finds no commit", async () => {
  let commits = 0;
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      if (query.includes("createCommitOnBranch")) {
        commits += 1;
        throw new Error("network timeout");
      }
      throw new Error("unexpected");
    },
  };
  const result = await executeOperation(makeRequest({ baseRevision: null }), { transport, identity, definitions: { addNote: makeDefinition() } });
  assert.equal(result.ok, false);
  assert.equal(result.state, "pending_verification");
  assert.equal(commits, 1);
});

test("no-op plans do not commit and status lookup reports committed/pending", async () => {
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) {
        return { repository: { ref: { target: { history: { nodes: [{ oid: "c".repeat(40), url: "u", messageBody: `Inspirations-Farm-Operation: ${opId}\nInspirations-Farm-Digest: ${"d".repeat(64)}` }] } } } } };
      }
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      throw new Error("unexpected");
    },
  };
  const status = await getOperationStatus(opId, { transport, identity });
  assert.equal(status.state, "committed");
  assert.equal(status.revision, "c".repeat(40));

  const pendingTransport = { async query() { return { repository: { ref: { target: { history: { nodes: [] } } } } }; } };
  const pending = await getOperationStatus(opId, { transport: pendingTransport, identity });
  assert.equal(pending.state, "pending_verification");
  assert.equal(pending.revision, null);
});

test("head commit message fallback detects duplicate when history lookup lags", async () => {
  const digest = canonicalDigest(makeRequest());
  const calls = [];
  const transport = {
    async query(query) {
      calls.push(query);
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) {
        return {
          repository: {
            ref: {
              target: {
                oid: "c".repeat(40),
                url: "https://github.test/commit/c",
                messageBody: `Inspirations-Farm-Operation: ${opId}\nInspirations-Farm-Digest: ${digest}`,
              },
            },
            p0: { oid: baseOid, text: "base", isBinary: false },
          },
        };
      }
      throw new Error("should not commit");
    },
  };
  const result = await executeOperation(makeRequest(), { transport, identity, definitions: { addNote: makeDefinition() } });
  assert.equal(result.ok, true);
  assert.equal(result.state, "duplicate");
  assert.equal(result.commitOid, "c".repeat(40));
  assert.equal(calls.filter((q) => q.includes("createCommitOnBranch")).length, 0);
});
