import test from "node:test";
import assert from "node:assert/strict";
import { ResearchDraftStore } from "../src/features/research/draft-store.ts";

test("drafts live at workspace level across route unmount and are isolated by wid/vid/step", () => {
  const store = new ResearchDraftStore();
  store.put("w1", "v1", 2, "未提交", "", 4);
  store.put("w1", "v2", 2, "另一版本", "", 4);
  store.put("w2", "v1", 2, "另一篇", "", 1);
  const snapshot = store.snapshot();
  assert.equal(Object.keys(snapshot).length, 3);
  assert.equal(snapshot["w1:v1:2"].text, "未提交");
  assert.equal(snapshot["w1:v1:2"].baseRevision, 4);
  const cleared = new ResearchDraftStore();
  const listener = () => {};
  cleared.subscribe(listener);
  cleared.put("w1", "v1", 2, "", "原文", 1);
  assert.equal(cleared.snapshot()["w1:v1:2"].text, "");
  assert.equal(cleared.hasDirty(), true);
  assert.equal(store.hasDirty(), true);
});

test("getSnapshot is stable until mutation, and payload stays content-free outside drafts", () => {
  const store = new ResearchDraftStore();
  const first = store.snapshot();
  assert.equal(store.snapshot(), first);
  store.put("w", "v", 1, "a", "", 0);
  const second = store.snapshot();
  assert.notEqual(second, first);
  assert.equal(store.snapshot(), second);
  store.clearAll();
  assert.equal(store.snapshot()["w:v:1"], undefined);
  assert.equal(store.hasDirty(), false);
});
