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
  assert.equal(parseTerms(Array.from({ length: 20 }, (_, i) => `t${i}`).join(",")).length, 12);
  assert.equal(validateDraft({ ...draft, interests: [{ ...draft.interests[0], terms: "" }] }).ok, false);
});

test("public query match shows local-only match and pause removes the reason", () => {
  const draft = toDraft(config);
  assert.deepEqual(localMatchPreview(draft, { title: "Working memory training", abstract: null }), ["记忆"]);
  const paused = toDraft({ ...config, interests: [{ ...config.interests[0], paused: true }] });
  assert.deepEqual(localMatchPreview(paused, { title: "Working memory training", abstract: null }), []);
});
