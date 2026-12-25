import test from "node:test";
import assert from "node:assert/strict";
import { fromDraft, localMatchPreview, parseTerms, toDraft, validateDraft } from "../src/features/research/preferences-model.ts";

const config = {
  interests: [
    { id: "a", label: "记忆", terms: ["Working Memory", "记忆"], priority: 3, mode: "deep", paused: false },
    { id: "b", label: "天文", terms: ["行星"], priority: 1, mode: "light", paused: true },
  ],
  mix: [60, 20, 20], limit: 10,
};

test("draft conversion keeps free labels, terms, priority, mode and paused", () => {
  const draft = toDraft(config);
  assert.equal(draft.interests[0].terms, "Working Memory、记忆");
  assert.equal(draft.interests[1].paused, true);
  const back = fromDraft(draft);
  assert.deepEqual(back.interests[0].terms, ["Working Memory", "记忆"]);
  assert.equal(back.interests[1].priority, 1);
  assert.equal(validateDraft(draft).ok, true);
});

test("invalid mix, empty label, duplicate and too many terms are rejected before any request", () => {
  const draft = toDraft(config);
  assert.equal(validateDraft({ ...draft, mix: ["60", "20", "19"] }).ok, false);
  assert.equal(validateDraft({ ...draft, mix: ["60", "20", "0", "0"] }).ok, false);
  assert.equal(validateDraft({ ...draft, mix: ["-1", "81", "20"] }).ok, false);
  assert.equal(validateDraft({ ...draft, limit: "0" }).ok, false);
  assert.equal(validateDraft({ ...draft, limit: "31" }).ok, false);
  assert.equal(validateDraft({ ...draft, interests: [draft.interests[0], { ...draft.interests[1], label: " 记忆 " }] }).ok, false);
  assert.equal(validateDraft({ ...draft, interests: [{ ...draft.interests[0], label: "" }] }).ok, false);
  assert.equal(parseTerms("a、b,c，d;e\nf").length, 6);
  // Formal contract: >12 terms is rejected before sending, never silently truncated.
  assert.equal(parseTerms(Array.from({ length: 20 }, (_, i) => `t${i}`).join(",")).length, 20);
  assert.equal(validateDraft({ ...draft, interests: [{ ...draft.interests[0], terms: "" }] }).ok, false);
  const tooManyTerms = Array.from({ length: 13 }, (_, i) => `t${i}`).join(",");
  const tooMany = validateDraft({ ...draft, interests: [{ ...draft.interests[0], terms: tooManyTerms }] });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /最多 12/);
  const longLabel = validateDraft({ ...draft, interests: [{ ...draft.interests[0], label: "字".repeat(81) }] });
  assert.equal(longLabel.ok, false);
  const longTerm = validateDraft({ ...draft, interests: [{ ...draft.interests[0], terms: "词".repeat(81) }] });
  assert.equal(longTerm.ok, false);
  const control = validateDraft({ ...draft, interests: [{ ...draft.interests[0], label: "记忆\u0007" }] });
  assert.equal(control.ok, false);
  const tooManyInterests = validateDraft({
    ...draft,
    interests: Array.from({ length: 65 }, (_, i) => ({ ...draft.interests[0], id: `id-${i}`, label: `方向${i}` })),
  });
  assert.equal(tooManyInterests.ok, false);
  const bigConfig = validateDraft({
    ...draft,
    interests: Array.from({ length: 40 }, (_, i) => ({
      ...draft.interests[0], id: "a", label: `方向${i}`,
      terms: Array.from({ length: 12 }, (_, j) => `${"词".repeat(70)}${i}-${j}`).join("、"),
    })),
  });
  assert.equal(bigConfig.ok, false);
  assert.match(bigConfig.error, /过大/);
});

test("public query match shows local-only match and pause removes the reason", () => {
  const draft = toDraft(config);
  assert.deepEqual(localMatchPreview(draft, { title: "Working memory training", abstract: null }), ["记忆"]);
  const paused = toDraft({ ...config, interests: [{ ...config.interests[0], paused: true }] });
  assert.deepEqual(localMatchPreview(paused, { title: "Working memory training", abstract: null }), []);
});
