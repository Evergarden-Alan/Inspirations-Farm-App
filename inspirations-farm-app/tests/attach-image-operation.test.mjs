import test from "node:test";
import assert from "node:assert/strict";

import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { OperationError } from "../src/lib/write-contract.ts";

const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const now = new Date("2026-07-01T04:00:00Z");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
const daily = "---\ntags:\n  - diary\ndate: 2026-07-01\n---\n# 当日日程\n\n## 今日杂记\n\n- **12:00** 已有杂记\n";
const file = (path, text) => ({ path, oid: gitBlobOid(text), text });
const snapshot = (files = [], dirs = {}) => ({
  headOid: "f".repeat(40),
  files: new Map(files.map((f) => [f.path, f])),
  directories: new Map(Object.entries(dirs)),
});
const request = (overrides = {}) => ({
  operationId: opId,
  kind: "attachImage",
  targetDate: "2026-07-01",
  targetId: null,
  baseRevision: gitBlobOid(daily),
  payload: { time: "12:00", text: "已有杂记", occurrence: 0, imageBase64: png },
  ...overrides,
});

test("attachImage commits image bytes and daily embed together", () => {
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", daily)], { "Assets/Sources": ["Pasted image 20260701120000.png"] });
  const result = OPERATION_DEFINITIONS.attachImage.plan(snap, request(), { now, digest: "d".repeat(64) });
  assert.equal(result.additions.length, 2);
  const image = result.additions.find((a) => a.path.startsWith("Assets/Sources/"));
  const dailyPatch = result.additions.find((a) => a.path === "Journal/Daily/2026-07-01.md");
  assert.equal(image.path, "Assets/Sources/Pasted image 20260701120000-2.png");
  assert.equal(image.contentsBase64, png);
  const updated = Buffer.from(dailyPatch.contentsBase64, "base64").toString("utf8");
  assert.ok(updated.includes("![[Pasted image 20260701120000-2.png]]"));
  assert.equal(result.result.filename, "Pasted image 20260701120000-2.png");
});

test("attachImage rejects invalid images, missing anchors and exhausted name suffixes", () => {
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", daily)], { "Assets/Sources": [] });
  assert.throws(
    () => OPERATION_DEFINITIONS.attachImage.plan(snap, request({ payload: { time: "12:00", text: "已有杂记", occurrence: 0, imageBase64: Buffer.from("not image").toString("base64") } }), { now, digest: "d" }),
    (e) => e instanceof OperationError && e.status === 415,
  );
  assert.throws(
    () => OPERATION_DEFINITIONS.attachImage.plan(snap, request({ payload: { time: "12:00", text: "不存在", occurrence: 0, imageBase64: png } }), { now, digest: "d" }),
    (e) => e instanceof OperationError && e.status === 404,
  );
  const names = ["", "-2", "-3", "-4", "-5"].map((suffix) => `Pasted image 20260701120000${suffix}.png`);
  const full = snapshot([file("Journal/Daily/2026-07-01.md", daily)], { "Assets/Sources": names });
  assert.throws(
    () => OPERATION_DEFINITIONS.attachImage.plan(full, request(), { now, digest: "d" }),
    (e) => e instanceof OperationError && e.status === 409,
  );
});
