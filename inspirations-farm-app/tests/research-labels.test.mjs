import test from "node:test";
import assert from "node:assert/strict";
import {
  localizedLabel,
  typeLabel,
  levelLabel,
  reviewLabel,
  reasonLabel,
  modeLabelZh,
  sourceSummary,
  briefSummaryText,
  cardGroundedText,
} from "../src/features/research/research-labels.ts";

test("all internal research enums render in Chinese", () => {
  for (const value of ["preprint", "conference", "journal", "review", "news", "other"]) {
    assert.match(typeLabel(value), /[一-鿿]/);
    assert.notEqual(typeLabel(value), value);
  }
  for (const value of ["citation", "abstract", "full"]) {
    assert.match(levelLabel(value), /[一-鿿]/);
  }
  assert.match(reviewLabel("unknown"), /未核实/);
  assert.match(reviewLabel("verified"), /核实/);
  for (const value of ["direct", "bridge", "explore"]) assert.match(reasonLabel(value), /[一-鿿]/);
  for (const value of ["deep", "light", "news"]) assert.match(modeLabelZh(value), /[一-鿿]/);
  assert.equal(localizedLabel("preprint"), typeLabel("preprint"));
  assert.equal(localizedLabel("light"), modeLabelZh("light"));
});

test("source summary counts unique sources and batches separately", () => {
  const latest = { day: "2026-12-25", status: "partial", sources: [
    { source: "arxiv", status: "ok", accepted: 3, rejected: 0 },
    { source: "arxiv", status: "ok", accepted: 1, rejected: 0 },
    { source: "crossref", status: "ok", accepted: 1, rejected: 0 },
    { source: "mit-news", status: "failed", accepted: 0, rejected: 0 },
  ] };
  const summary = sourceSummary(latest);
  assert.equal(summary.distinctSources, 3);
  assert.equal(summary.batches, 4);
  assert.equal(summary.completed, 2);
  assert.equal(summary.text, "3 个来源（4 批） · 2 个完成 · 1 个未完成");
  assert.deepEqual(summary.perSource.map((s) => s.source), ["arxiv", "crossref", "mit-news"]);
  const text = briefSummaryText({ latest, itemsCount: 10, hasNext: true, totalKnown: null });
  assert.match(text, /本页 10 条/);
  assert.match(text, /还有更多/);
});

test("grounded card text never invents an abstract or reason", () => {
  assert.equal(cardGroundedText({ why: { blocks: [{ kind: "fact", text: "事实依据", refs: [] }] }, reason: "direct" }), "事实依据");
  assert.match(cardGroundedText({ why: null, reason: "direct" }), /命中你关注/);
  assert.match(cardGroundedText({ why: null, reason: null }), /尚无摘要/);
  assert.equal(cardGroundedText({ why: { blocks: [] }, reason: "explore" }).includes("虚构"), false);
});
