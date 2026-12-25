import test from "node:test";
import assert from "node:assert/strict";
import {
  draftKey,
  hasDirtyDrafts,
  pruneSavedDrafts,
  putDraft,
  reconcileSavedDraft,
} from "../src/features/research/reading-model.ts";

test("draft tracks original text and revision, including clearing text to empty", () => {
  const cleaned = putDraft({}, "w", "v", 2, "原内容", "原内容", 3);
  assert.deepEqual(cleaned, {});
  const cleared = putDraft({}, "w", "v", 2, "", "原内容", 3);
  assert.equal(cleared[draftKey("w", "v", 2)].text, "");
  assert.equal(cleared[draftKey("w", "v", 2)].dirty, true);
  assert.equal(cleared[draftKey("w", "v", 2)].originalText, "原内容");
  assert.equal(cleared[draftKey("w", "v", 2)].baseRevision, 3);
  assert.equal(hasDirtyDrafts(cleared), true);
  const restored = putDraft(cleared, "w", "v", 2, "原内容", "原内容", 3);
  assert.equal(restored[draftKey("w", "v", 2)], undefined);
  assert.equal(hasDirtyDrafts(restored), false);
});

test("late save receipt never clears edits typed after submit", () => {
  const edits = putDraft({}, "w", "v", 2, "句子一", "", 1);
  const duringSave = putDraft(edits, "w", "v", 2, "句子一和二", "", 1);
  const kept = reconcileSavedDraft(duringSave[draftKey("w", "v", 2)], "句子一", 2);
  assert.equal(kept.text, "句子一和二");
  assert.equal(kept.dirty, true);
  assert.equal(kept.originalText, "句子一");
  assert.equal(kept.baseRevision, 2);
  const submittedOnly = reconcileSavedDraft(edits[draftKey("w", "v", 2)], "句子一", 2);
  assert.equal(submittedOnly, undefined);
});

test("a confirmed save prunes matching drafts but keeps newer or other-target edits", () => {
  const map = putDraft(
    putDraft(putDraft({}, "w", "v", 2, "已保存", "", 1), "w", "v", 3, "后续编辑", "", 1),
    "w", "v2", 2, "另一版本", "", 1,
  );
  const next = pruneSavedDrafts(map, "w", "v", [{ text: "" }, { text: "已保存" }, { text: "" }, { text: "" }, { text: "" }, { text: "" }]);
  assert.equal(next[draftKey("w", "v", 2)], undefined);
  assert.equal(next[draftKey("w", "v", 3)].text, "后续编辑");
  assert.equal(next[draftKey("w", "v2", 2)].text, "另一版本");
  assert.equal(pruneSavedDrafts(next, "w", "v", [{ text: "" }, { text: "已保存" }, { text: "" }, { text: "" }, { text: "" }, { text: "" }]), next);
});
