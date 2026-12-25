import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { previewReading } from "../src/features/research/preview.ts";

const contract = JSON.parse(readFileSync(new URL("../../personal-core/tests/fixtures/research/contract.json", import.meta.url), "utf8"));

function detail(overrides = {}) {
  const base = structuredClone(contract.detail);
  return { ...base, ...overrides };
}

test("preview keeps source, machine, personal and questions separated", () => {
  const d = detail();
  const reading = {
    ...d.reading,
    notes: [{ text: "我的理解：需要对照难度", locator: "§3" }, ...d.reading.notes.slice(1)],
  };
  const objects = [{ oid: d.links[0].oid, kind: "question", label: "难度是否一致？", revision: 1 }];
  const preview = previewReading(d, null, reading, objects);
  const byKey = Object.fromEntries(preview.sections.map((s) => [s.key, s]));
  assert.ok(byKey.source.items[0].text.includes("Synthetic fact"));
  assert.ok(byKey.source.items[0].refs[0].locator === "Abstract");
  assert.ok(byKey.machine.items.some((i) => i.text.startsWith("推荐理由")));
  assert.ok(byKey.personal.items.some((i) => i.text.includes("我的理解")));
  assert.ok(byKey.questions.items.some((i) => i.text === "难度是否一致？"));
  assert.equal(preview.withdrawn, false);
  // Machine explanation never appears in personal section.
  assert.equal(byKey.personal.items.some((i) => i.text.startsWith("推荐理由")), false);
});

test("unsaved draft is labelled and old-version draft is not merged into current version", () => {
  const d = detail();
  const draft = { vid: d.current.vid, mode: "deep", step: 2, text: "草稿文本", dirty: true };
  const preview = previewReading(d, draft, d.reading, []);
  assert.equal(preview.draft, true);
  const personal = preview.sections.find((s) => s.key === "personal");
  assert.ok(personal.items.some((i) => i.text === "草稿文本" && i.kind === "annotation"));
  const other = { ...draft, vid: "00000000-0000-4000-8000-0000000000ff" };
  const preview2 = previewReading(d, other, d.reading, []);
  assert.equal(preview2.draft, false);
  assert.equal(preview2.sections.find((s) => s.key === "personal").items.some((i) => i.text === "草稿文本"), false);
});

test("withdrawn material hides source and machine blocks but keeps personal notes", () => {
  const d = detail({ card: null, current: { ...contract.detail.current, status: "withdrawn", payload: null } });
  const reading = { ...d.reading, notes: [{ text: "保留的笔记", locator: "" }, ...d.reading.notes.slice(1)] };
  const preview = previewReading(d, null, reading, []);
  assert.equal(preview.withdrawn, true);
  assert.equal(preview.sections.find((s) => s.key === "source").items.length, 0);
  assert.equal(preview.sections.find((s) => s.key === "machine").items.length, 0);
  assert.ok(preview.sections.find((s) => s.key === "personal").items.some((i) => i.text === "保留的笔记"));
});

test("preview text is data only and never HTML; no archive/success claim in preview UI source", () => {
  const d = detail();
  const reading = { ...d.reading, notes: [{ text: "<script>alert(1)</script>\n```code```\ntitle: x", locator: "" }, ...d.reading.notes.slice(1)] };
  const preview = previewReading(d, null, reading, []);
  const text = preview.sections.flatMap((s) => s.items.map((i) => i.text)).join("\n");
  assert.ok(text.includes("<script>alert(1)</script>"));
  const src = readFileSync(new URL("../src/features/research/reading-preview.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("dangerouslySetInnerHTML") === false);
  assert.ok(!/已归档|写入 Obsidian 成功|已保存到 Obsidian/.test(src));
  assert.ok(src.includes("仅预览"));
});
