import test from "node:test";
import assert from "node:assert/strict";

import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { parseFrontmatter } from "../src/lib/markdown-utils.ts";
import { OperationError } from "../src/lib/write-contract.ts";
import { parseInspirationFile } from "../src/lib/github.ts";

const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const now = new Date("2026-07-01T04:00:00Z");
const file = (path, text) => ({ path, oid: gitBlobOid(text), text });
const snapshot = (files = []) => ({
  headOid: "f".repeat(40),
  files: new Map(files.map((f) => [f.path, f])),
  directories: new Map(),
});
const request = (overrides = {}) => ({
  operationId: opId, kind: "createInspiration", targetDate: null, targetId: null, baseRevision: null, payload: {}, ...overrides,
});
const plan = (kind, snap, req) => OPERATION_DEFINITIONS[kind].plan(snap, req, { now, digest: "d".repeat(64) });

test("createInspiration writes structured YAML and rejects same-second/existing target", () => {
  const req = request({ payload: { content: "新想法", priority: "p1", tags: ["[", "safe]\nextraField: injected\n#"] } });
  const paths = OPERATION_DEFINITIONS.createInspiration.paths(req, { now });
  assert.deepEqual(paths, ["Inspirations/2026-07-01-120000.md"]);
  const result = plan("createInspiration", snapshot(), req);
  assert.equal(result.additions[0].path, "Inspirations/2026-07-01-120000.md");
  const text = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  const fm = parseFrontmatter(text);
  assert.deepEqual(fm.tags, ["[", "safe]\nextraField: injected\n#"]);
  assert.equal(fm.extraField, undefined);
  assert.equal(fm.priority, "p1");
  assert.ok(text.endsWith("# 新想法"));
  assert.throws(
    () => plan("createInspiration", snapshot([file("Inspirations/2026-07-01-120000.md", "x")]), req),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "ID_CONFLICT",
  );
  assert.throws(
    () => plan("createInspiration", snapshot(), request({ payload: { content: "x", priority: "p9" } })),
    (e) => e instanceof OperationError && e.status === 400,
  );
});

test("appendInspirationPatch requires matching baseRevision and appends timestamped patch", () => {
  const path = "Inspirations/2026-07-01-120000.md";
  const raw = "---\ntype: inspiration\nstatus: active\n---\n# Title\n\n## 追加记录\n";
  const snap = snapshot([file(path, raw)]);
  const req = request({
    kind: "appendInspirationPatch", targetId: "2026-07-01-120000", baseRevision: gitBlobOid(raw), payload: { content: "补充" },
  });
  const result = plan("appendInspirationPatch", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(updated, /- \*\*\d{4}-\d{2}-\d{2} \d{2}:\d{2}\*\* 补充/);
  assert.equal(result.result.patch.content, "补充");
  assert.throws(
    () => plan("appendInspirationPatch", snap, { ...req, baseRevision: "a".repeat(40) }),
    (e) => e instanceof OperationError && e.status === 409,
  );
  assert.throws(
    () => plan("appendInspirationPatch", snap, { ...req, targetId: "bad" }),
    (e) => e instanceof OperationError && e.status === 400,
  );
});

test("setInspirationStatus updates frontmatter structurally and delete removes exactly one path", () => {
  const path = "Inspirations/2026-07-01-120000.md";
  const raw = "---\ntype: inspiration\nstatus: active\ncreate: 2026-07-01 12:00:00\n---\n# T\nbody status: fake\n";
  const snap = snapshot([file(path, raw)]);
  const statusReq = request({
    kind: "setInspirationStatus", targetId: "2026-07-01-120000", baseRevision: gitBlobOid(raw), payload: { status: "completed" },
  });
  const statusResult = plan("setInspirationStatus", snap, statusReq);
  const updated = Buffer.from(statusResult.additions[0].contentsBase64, "base64").toString("utf8");
  assert.equal(parseFrontmatter(updated).status, "completed");
  assert.equal(parseFrontmatter(updated).create, "2026-07-01 12:00:00");
  assert.ok(updated.includes("body status: fake"));
  assert.throws(
    () => plan("setInspirationStatus", snap, { ...statusReq, payload: { status: "deleted" } }),
    (e) => e instanceof OperationError && e.status === 400,
  );
  const deleteResult = plan("deleteInspiration", snap, request({
    kind: "deleteInspiration", targetId: "2026-07-01-120000", baseRevision: gitBlobOid(raw), payload: {},
  }));
  assert.deepEqual(deleteResult.deletions, [{ path }]);
  assert.equal(deleteResult.additions.length, 0);
});

test("syncIdeas writes all active ids in one commit and skips missing/already-completed", () => {
  const a = "Inspirations/2026-07-01-111111.md";
  const b = "Inspirations/2026-07-01-222222.md";
  const snap = snapshot([
    file(a, "---\nstatus: active\n---\n# A"),
    file(b, "---\nstatus: completed\n---\n# B"),
  ]);
  const req = request({
    kind: "syncIdeas",
    payload: { ideaIds: ["2026-07-01-111111", "2026-07-01-222222", "2026-07-01-333333"] },
  });
  const result = plan("syncIdeas", snap, req);
  assert.equal(result.additions.length, 1);
  assert.equal(result.additions[0].path, a);
  assert.deepEqual(result.result.synced, ["2026-07-01-111111"]);
  assert.deepEqual(result.result.skipped, ["2026-07-01-222222"]);
  assert.deepEqual(result.result.missing, ["2026-07-01-333333"]);
  assert.throws(
    () => plan("syncIdeas", snap, request({ kind: "syncIdeas", payload: { ideaIds: Array.from({ length: 101 }, (_, i) => `2026-07-01-${String(i).padStart(6, "0")}`) } })),
    (e) => e instanceof OperationError && e.status === 400,
  );
});

test("parseInspirationFile returns parseError instead of breaking the batch", () => {
  const good = parseInspirationFile(
    { name: "2026-07-01-120000.md", path: "Inspirations/2026-07-01-120000.md", sha: "s1" },
    "---\ntype: inspiration\nstatus: active\n---\n# Good\n\nbody",
  );
  assert.equal(good.title, "Good");
  assert.equal(good.parseError, undefined);
  const bad = parseInspirationFile(
    { name: "2026-07-01-130000.md", path: "Inspirations/2026-07-01-130000.md", sha: "s2" },
    "---\ntags: [\n---\n# Bad",
  );
  assert.equal(bad.path, "Inspirations/2026-07-01-130000.md");
  assert.match(bad.parseError, /YAML|unexpected|flow/i);
});
