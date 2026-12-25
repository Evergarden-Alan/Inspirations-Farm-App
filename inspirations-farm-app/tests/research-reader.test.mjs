import test from "node:test";
import assert from "node:assert/strict";
import {
  canEditReading,
  canSaveDeep,
  draftKey,
  effectiveMode,
  keepUnsentDrafts,
  mayFinish,
  stagePrompt,
  stepTitle,
  switchTrack,
} from "../src/features/research/reading-model.ts";
import { planSaveAndContinue } from "../src/features/research/commands.ts";

test("track switch is display-only and does not touch notes or stage", () => {
  const draft = { vid: "v1", mode: "deep", step: 3, text: "我的判断", dirty: true };
  const light = switchTrack(draft, "light");
  assert.deepEqual(light, { vid: "v1", mode: "light", step: 3, text: "我的判断", dirty: true });
  assert.equal(draft.mode, "deep");
  assert.equal(switchTrack(light, "deep").text, "我的判断");
});

test("finish requires stage 6, original declaration and not already finished", () => {
  assert.equal(mayFinish(6, true, false), true);
  assert.equal(mayFinish(6, false, false), false);
  assert.equal(mayFinish(5, true, false), false);
  assert.equal(mayFinish(6, true, true), false);
  assert.equal(canEditReading(false), true);
  assert.equal(canEditReading(true), false);
});

test("effective mode is manual override first, then frozen issue mode, then light; news stays news", () => {
  assert.equal(effectiveMode({ type: "news", libraryMode: "deep", frozenMode: "deep" }), "news");
  assert.equal(effectiveMode({ type: "preprint", libraryMode: "light", frozenMode: "deep" }), "light");
  assert.equal(effectiveMode({ type: "preprint", libraryMode: null, frozenMode: "deep" }), "deep");
  assert.equal(effectiveMode({ type: "preprint", libraryMode: null, frozenMode: "explore" }), "light");
  assert.equal(effectiveMode({ type: "journal", libraryMode: null, frozenMode: null }), "light");
  assert.equal(canSaveDeep({ draft: { vid: "v", mode: "light", step: 1, text: "", dirty: false }, saving: false }), false);
  assert.equal(canSaveDeep({ draft: { vid: "v", mode: "deep", step: 1, text: "", dirty: false }, saving: false }), true);
});

test("unsaved drafts are kept by wid, vid and step", () => {
  const previous = { [draftKey("w", "v1", 2)]: { step: 2, text: "old", dirty: true } };
  const kept = keepUnsentDrafts(previous, "w", "v1", [{ step: 2, text: "old" }, { step: 3, text: "new" }], new Set());
  assert.equal(kept[draftKey("w", "v1", 2)].text, "old");
  assert.equal(kept[draftKey("w", "v1", 3)].text, "new");
  assert.equal(Object.keys(previous).length, 1);
  const cleared = keepUnsentDrafts(previous, "w", "v1", [{ step: 2, text: "old" }], new Set([2]));
  assert.equal(cleared[draftKey("w", "v1", 2)], undefined);
});

test("save and continue is two commands and reports partial success when bookmark fails", () => {
  const calls = [];
  const plan = planSaveAndContinue({
    wid: "w", vid: "v", step: 3, text: "结果判断", revision: 2,
    send: (cmd) => {
      calls.push(cmd);
      if (cmd.action === "checkpoint") {
        return { ok: true, receipt: { operationId: cmd.operationId, target: cmd.target, revision: 3, action: cmd.action, appliedAt: "t" } };
      }
      return { ok: false, code: "REVISION_CONFLICT" };
    },
  });
  assert.deepEqual(calls.map((c) => c.action), ["checkpoint", "setStage"]);
  assert.equal(calls[0].expectedRevision, 2);
  assert.equal(calls[1].expectedRevision, 3);
  assert.equal(plan.state, "partial");
  assert.equal(plan.savedNote, true);
  assert.equal(plan.bookmarkMoved, false);
  assert.equal(plan.verifyOperationId, calls[1].operationId);
});

test("stages have six ordered titles and prompts", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(stepTitle), ["问题", "方法", "结果", "质疑", "复述", "留档"]);
  assert.ok(stagePrompt(5).includes("自己的话"));
});
