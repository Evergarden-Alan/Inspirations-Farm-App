import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../src/features/inspirations/inspiration-feed.tsx", import.meta.url), "utf8");

test("inspiration parseError items show a visible error and disable mutating actions", () => {
  assert.match(source, /parseError\?: string/);
  assert.match(source, /item\.parseError/);
  assert.match(source, /加载失败/);
  const cardStart = source.indexOf("function InspirationCard(");
  const card = source.slice(cardStart);
  assert.match(card, /actionsDisabled|parseError/);
  assert.match(source, /disabled=\{disabled \|\| Boolean\(item\.parseError\)\}|actionsDisabled/);
});
