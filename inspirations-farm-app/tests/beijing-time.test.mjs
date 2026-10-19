import assert from "node:assert/strict";
import test from "node:test";

import { getLogicalBeijingDateString } from "../src/lib/beijing-time.ts";

/** Build a Date from a UTC instant so tests pin exact Beijing wall-clock moments. */
function utc(iso) {
  return new Date(iso);
}

test("logical day keeps the calendar date from 04:00 onwards", () => {
  // 2026-10-19 04:00:00 Beijing == 2026-10-18 20:00:00 UTC
  assert.equal(getLogicalBeijingDateString(utc("2026-10-18T20:00:00Z")), "2026-10-19");
  // Mid-afternoon
  assert.equal(getLogicalBeijingDateString(utc("2026-10-19T08:00:00Z")), "2026-10-19");
  // 23:59:59 Beijing
  assert.equal(getLogicalBeijingDateString(utc("2026-10-19T15:59:59Z")), "2026-10-19");
});

test("logical day maps 00:00–03:59 Beijing to the previous date", () => {
  // 2026-10-19 03:59:59.999 Beijing
  assert.equal(getLogicalBeijingDateString(utc("2026-10-18T19:59:59.999Z")), "2026-10-18");
  // Exactly midnight Beijing
  assert.equal(getLogicalBeijingDateString(utc("2026-10-18T16:00:00Z")), "2026-10-18");
  // Deep night before the day rolls over
  assert.equal(getLogicalBeijingDateString(utc("2026-10-18T17:30:00Z")), "2026-10-18");
});

test("logical day rolls over correctly across month boundaries", () => {
  // 2026-11-01 02:00 Beijing -> still 10-31
  assert.equal(getLogicalBeijingDateString(utc("2026-10-31T18:00:00Z")), "2026-10-31");
  // 2026-11-01 04:00 Beijing -> 11-01
  assert.equal(getLogicalBeijingDateString(utc("2026-10-31T20:00:00Z")), "2026-11-01");
});
