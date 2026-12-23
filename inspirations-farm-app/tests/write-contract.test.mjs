import test from "node:test";
import assert from "node:assert/strict";

import {
  OPERATION_BODY_MAX_BYTES,
  OperationError,
  assertBase64ImageSize,
  buildDailyTemplate,
  buildInspirationMarkdown,
  buildWikiLink,
  canonicalDigest,
  dailyPath,
  inspirationPath,
  isValidCalendarDate,
  isValidIdeaId,
  isValidOperationId,
  normalizeTags,
  requireBaseRevision,
  requireDate,
  requireIdeaId,
  requireString,
} from "../src/lib/write-contract.ts";
import { parseFrontmatter } from "../src/lib/markdown-utils.ts";

test("strict calendar dates reject normalized/impossible dates", () => {
  assert.equal(isValidCalendarDate("2026-02-28"), true);
  assert.equal(isValidCalendarDate("2024-02-29"), true);
  assert.equal(isValidCalendarDate("2026-02-30"), false);
  assert.equal(isValidCalendarDate("2026-13-01"), false);
  assert.equal(isValidCalendarDate("2026-2-1"), false);
  assert.equal(requireDate("2026-05-01"), "2026-05-01");
  assert.throws(() => requireDate("2026-02-30"), (e) => e instanceof OperationError && e.status === 400);
});

test("business IDs and paths reject traversal and unknown formats", () => {
  assert.equal(isValidIdeaId("2026-07-01-123456"), true);
  assert.equal(isValidIdeaId("2026-02-30-123456"), false);
  assert.equal(isValidIdeaId("../2026-07-01-123456"), false);
  assert.equal(isValidOperationId("38a7ac32-800e-4ac3-b328-9610214c2565"), true);
  assert.equal(isValidOperationId("not-a-uuid"), false);
  assert.equal(dailyPath("2026-07-01"), "Journal/Daily/2026-07-01.md");
  assert.equal(inspirationPath("2026-07-01-123456"), "Inspirations/2026-07-01-123456.md");
  assert.throws(() => dailyPath("../2026-07-01"), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => requireIdeaId("2026-07-01-123456/../../x"), (e) => e instanceof OperationError && e.status === 400);
  assert.equal(requireBaseRevision("a".repeat(40)), "a".repeat(40));
  assert.throws(() => requireBaseRevision("short"), (e) => e instanceof OperationError && e.status === 400);
});

test("tags are trimmed, bounded and YAML-safe", () => {
  assert.deepEqual(normalizeTags([" a ", "b"]), ["a", "b"]);
  assert.deepEqual(normalizeTags(["["]), ["["]);
  assert.deepEqual(normalizeTags(["safe]\nextraField: injected\n#"]), ["safe]\nextraField: injected\n#"]);
  assert.throws(() => normalizeTags(Array.from({ length: 11 }, (_, i) => `t${i}`)), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => normalizeTags(["x".repeat(51)]), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => normalizeTags(["  "]), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => requireString("", "content"), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => requireString("x".repeat(10001), "content"), (e) => e instanceof OperationError && e.status === 400);
});

test("structured inspiration frontmatter survives adversarial tags and titles", () => {
  const tags = ["[", "safe]\nextraField: injected\n#"];
  const markdown = buildInspirationMarkdown({
    content: "想法正文",
    priority: "p1",
    tags,
    createdAt: "2026-07-01 12:34:56",
  });
  const data = parseFrontmatter(markdown);
  assert.deepEqual(data.tags, tags);
  assert.equal(data.extraField, undefined);
  assert.equal(data.type, "inspiration");
  assert.equal(data.status, "active");
  assert.equal(data.priority, "p1");
  assert.equal(data.create, "2026-07-01 12:34:56");
  assert.match(markdown, /# 想法正文$/);
});

test("wiki links sanitize untrusted titles", () => {
  const link = buildWikiLink("2026-07-01-123456", "line1\nline2 | x]] y");
  assert.ok(link.startsWith("[[2026-07-01-123456|"));
  assert.ok(link.endsWith("]]"));
  const alias = link.slice(2 + "2026-07-01-123456|".length, -2);
  assert.ok(!alias.includes("\n"));
  assert.ok(!alias.includes("|"));
  assert.ok(!alias.includes("]]"));
});

test("daily template applies date and strips stale placeholder", () => {
  const template = "---\ndate: {{date}}\n---\n# 当日日程\n%%TODO_PLACEHOLDER%%\n## 今日杂记\n";
  const result = buildDailyTemplate("2026-07-01", template);
  assert.match(result, /date: 2026-07-01/);
  assert.ok(!result.includes("%%TODO_PLACEHOLDER%%"));
  assert.ok(!result.includes("{{date}}"));
});

test("canonical digest is stable across key order and changes with payload", () => {
  const base = { kind: "addNote", targetDate: "2026-07-01", targetId: null, baseRevision: "a".repeat(40), payload: { content: "hello", n: 1 } };
  const reordered = { payload: { n: 1, content: "hello" }, baseRevision: "a".repeat(40), targetId: null, targetDate: "2026-07-01", kind: "addNote" };
  assert.equal(canonicalDigest(base), canonicalDigest(reordered));
  assert.notEqual(canonicalDigest(base), canonicalDigest({ ...base, payload: { content: "hello2", n: 1 } }));
});

test("operation image budget fits under the Vercel 4.5MB body cap", () => {
  const maxChars = Math.ceil((3 * 1024 * 1024 * 4) / 3);
  assert.doesNotThrow(() => assertBase64ImageSize("A".repeat(maxChars)));
  assert.throws(
    () => assertBase64ImageSize("A".repeat(maxChars + 1024)),
    (e) => e instanceof OperationError && e.status === 413 && e.code === "IMAGE_TOO_LARGE",
  );
  assert.ok(maxChars + 4096 <= OPERATION_BODY_MAX_BYTES);
  assert.ok(OPERATION_BODY_MAX_BYTES <= Math.floor(4.5 * 1024 * 1024));
});
