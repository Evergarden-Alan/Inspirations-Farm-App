import assert from "node:assert/strict";
import test from "node:test";
import { getNextLogicalDayBoundary, isNewLogicalDay, isLogicalDateString } from "../src/lib/logical-day.ts";

test("next boundary is the next Beijing 04:00 including month/year ends", () => {
  assert.equal(getNextLogicalDayBoundary(new Date("2026-10-18T19:59:59.999Z")).toISOString(), "2026-10-18T20:00:00.000Z");
  assert.equal(getNextLogicalDayBoundary(new Date("2026-10-18T20:00:00.000Z")).toISOString(), "2026-10-19T20:00:00.000Z");
  assert.equal(getNextLogicalDayBoundary(new Date("2026-12-31T15:00:00.000Z")).toISOString(), "2026-12-31T20:00:00.000Z");
});

test("new logical day is detected but does not mutate viewDate", () => {
  assert.equal(isNewLogicalDay("2026-10-18", new Date("2026-10-18T19:59:59Z")), false);
  assert.equal(isNewLogicalDay("2026-10-18", new Date("2026-10-18T20:00:00Z")), true);
  assert.equal(isNewLogicalDay("2026-10-19", new Date("2026-10-18T20:00:00Z")), false);
});

test("logical date strings are real calendar dates", () => {
  assert.equal(isLogicalDateString("2026-12-24"), true);
  assert.equal(isLogicalDateString("2026-02-30"), false);
  assert.equal(isLogicalDateString("2026-1-1"), false);
  assert.equal(isLogicalDateString("../2026-12-24"), false);
});
