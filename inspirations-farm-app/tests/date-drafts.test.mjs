import assert from "node:assert/strict";
import test from "node:test";
import { draftStorageKey } from "../src/lib/date-drafts.ts";

test("drafts are isolated by scope and date", () => {
  assert.notEqual(draftStorageKey("jottings-note", "2026-07-01"), draftStorageKey("jottings-note", "2026-07-02"));
  assert.notEqual(draftStorageKey("jottings-note", "2026-07-01"), draftStorageKey("daily-task", "2026-07-01"));
});
