import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../src/features/inspirations/inspiration-feed.tsx", import.meta.url), "utf8");

test("ordinary inspiration removal archives with undo and permanent delete requires confirmation", () => {
  assert.ok(!source.includes("pendingDelete"));
  assert.ok(!source.includes("3500"));
  assert.match(source, /apiOperation\(\s*"setInspirationStatus",\s*\{\s*status:\s*"completed"\s*\}/);
  assert.match(source, /apiOperation\(\s*"setInspirationStatus",\s*\{\s*status:\s*"active"\s*\}/);
  assert.match(source, /归档/);
  assert.match(source, /恢复/);
  assert.match(source, /永久删除/);
  assert.match(source, /permanentDeleteFor/);
  assert.match(source, /确认永久删除/);
  assert.match(source, /\.title/);
});

test("permanent delete is not optimistic and failures keep the item", () => {
  const start = source.indexOf("async function execPermanentDelete");
  assert.ok(start >= 0);
  const end = source.indexOf("async function", start + 10);
  const fn = source.slice(start, end === -1 ? undefined : end);
  const okIndex = fn.indexOf("if (result.ok)");
  assert.ok(okIndex > 0);
  assert.ok(!/setItems\([^\n]*filter/.test(fn.slice(0, okIndex)), "must not optimistically remove");
  assert.match(fn.slice(okIndex), /setItems\(/);
  assert.match(fn, /result\.state === "pending_verification"/);
});

test("archived items remain recoverable through the archived API list", () => {
  const source = readFileSync(new URL("../src/features/inspirations/inspiration-feed.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/api/github/route.ts", import.meta.url), "utf8");
  assert.match(source, /archived=1/);
  assert.match(source, /archivedItems/);
  assert.match(source, /已归档/);
  assert.match(route, /archived/);
});
