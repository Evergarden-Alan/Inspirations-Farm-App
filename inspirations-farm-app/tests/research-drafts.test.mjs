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

// --- W1: cross-page recovery must compare the stored original with the current remote note ---
import {
  draftMatchesRemote,
  isStaleDraft,
  markStaleIfDiverged,
  reconcileAfterSave,
} from "../src/features/research/reading-model.ts";

test("reopened draft keeps its original text/revision and detects divergence from remote note", () => {
  const map = putDraft({}, "w", "v", 2, "本地稿", "原文", 3);
  assert.equal(draftMatchesRemote(map, "w", "v", 2, "原文"), true);
  assert.equal(draftMatchesRemote(map, "w", "v", 2, "另一端新结论"), false);
  assert.equal(isStaleDraft(map[draftKey("w", "v", 2)], "另一端新结论"), true);
  assert.equal(isStaleDraft(map[draftKey("w", "v", 2)], "原文"), false);
  // Recomputed against a changed remote note: mark stale so save must compare first.
  const marked = markStaleIfDiverged(map, "w", "v", 2, "另一端新结论", 5);
  const entry = marked[draftKey("w", "v", 2)];
  assert.equal(entry.stale, true);
  assert.equal(entry.remoteText, "另一端新结论");
  assert.equal(entry.baseRevision, 5);
  assert.equal(entry.originalText, "原文");
  // Other steps and other versions are untouched.
  assert.equal(markStaleIfDiverged(map, "w", "v", 2, "原文", 5)[draftKey("w", "v", 2)].stale, undefined);
  const other = putDraft(map, "w", "v", 3, "第三步", "三步原文", 3);
  assert.equal(markStaleIfDiverged(other, "w", "v", 2, "另一端新结论", 5)[draftKey("w", "v", 3)].stale, undefined);
});

test("putDraft while a save is in flight keeps clearing to empty as an explicit later edit", () => {
  // Save submitted "保存时的内容" against original "原文"; user clears input while response is pending.
  const inFlight = putDraft({}, "w", "v", 2, "保存时的内容", "原文", 1);
  const cleared = putDraft(inFlight, "w", "v", 2, "", "原文", 1, "保存时的内容");
  const after = reconcileAfterSave(cleared[draftKey("w", "v", 2)], "保存时的内容", 2, "原文");
  assert.equal(after.text, "");
  assert.equal(after.dirty, true);
  assert.equal(after.originalText, "保存时的内容");
  assert.equal(after.baseRevision, 2);
  // Typing back the pre-save text is also a newer edit than the submitted snapshot.
  const reverted = putDraft(inFlight, "w", "v", 2, "原文", "原文", 1, "保存时的内容");
  const kept = reconcileAfterSave(reverted[draftKey("w", "v", 2)], "保存时的内容", 2, "原文");
  assert.equal(kept.text, "原文");
  assert.equal(kept.dirty, true);
  assert.equal(kept.originalText, "保存时的内容");
  assert.equal(kept.baseRevision, 2);
  // Only an unchanged draft matching the submitted snapshot retires.
  assert.equal(reconcileAfterSave(inFlight[draftKey("w", "v", 2)], "保存时的内容", 2, "原文"), undefined);
});

test("stale draft cannot be silently retried with the latest revision without choosing local", () => {
  const stale = { step: 2, text: "本地稿", dirty: true, originalText: "原文", baseRevision: 3, stale: true, remoteText: "另一端新结论" };
  assert.equal(canSubmitWithoutChoice(stale, "另一端新结论"), false);
  assert.equal(canSubmitWithoutChoice(stale, "原文"), false);
  assert.equal(canSubmitWithoutChoice({ step: 2, text: "本地稿", dirty: true, originalText: "原文", baseRevision: 3, stale: false }, "原文"), true);
  assert.equal(canSubmitWithoutChoice({ ...stale, stale: false }, "另一端新结论"), false);
  assert.equal(canSubmitWithoutChoice(undefined, "另一端新结论"), true);
  // After explicit local choice, draft becomes aligned with the seen remote revision.
  const chosen = chooseLocalDraft(stale, "另一端新结论", 5);
  assert.equal(chosen.stale, false);
  assert.equal(chosen.originalText, "另一端新结论");
  assert.equal(chosen.baseRevision, 5);
  assert.equal(chosen.text, "本地稿");
  assert.equal(chosen.dirty, true);
});

import { canSubmitWithoutChoice, chooseLocalDraft } from "../src/features/research/reading-model.ts";
