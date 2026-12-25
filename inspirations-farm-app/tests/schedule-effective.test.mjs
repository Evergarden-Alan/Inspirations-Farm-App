import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultDisableEffectiveDate,
  defaultRuleEffectiveDate,
  hasStartedSlotToday,
  nextShanghaiDay,
  suggestionAfterStarted,
} from "../src/features/daily/schedule-effective.ts";

test("effective dates default to a usable Shanghai calendar day rather than a stale view or old start", () => {
  // Viewing an old day still proposes today's Shanghai calendar date.
  assert.equal(defaultRuleEffectiveDate({ today: "2026-12-24", ruleEffectiveFrom: "2026-12-20", hasStartedToday: false }), "2026-12-24");
  // Today already has a started slot: propose the next Shanghai calendar day.
  assert.equal(defaultRuleEffectiveDate({ today: "2026-12-24", ruleEffectiveFrom: "2026-12-24", hasStartedToday: true }), "2026-12-25");
  assert.equal(defaultRuleEffectiveDate({ today: "2026-12-24", ruleEffectiveFrom: "2026-12-30", hasStartedToday: true }), "2026-12-30");
  assert.equal(defaultDisableEffectiveDate({ today: "2026-12-24", hasStartedToday: false }), "2026-12-24");
  assert.equal(defaultDisableEffectiveDate({ today: "2026-12-24", hasStartedToday: true }), "2026-12-25");
  assert.equal(nextShanghaiDay("2026-12-31"), "2027-01-01");
  assert.equal(nextShanghaiDay("2028-02-28"), "2028-02-29");
  assert.equal(suggestionAfterStarted("2026-12-20", "2026-12-24"), "2026-12-25");
  assert.equal(suggestionAfterStarted("2026-12-26", "2026-12-24"), "2026-12-27");
});

test("started-today detection uses actual Shanghai start timestamps, including before 04:00", () => {
  const slots = [
    { startsAt: "2026-12-24T01:00:00+08:00" },
    { startsAt: "2026-12-24T10:00:00+08:00" },
    { startsAt: "2026-12-23T23:50:00+08:00" },
  ];
  // 00:30 before 04:00 on Dec 24: 01:00 slot has not started yet.
  assert.equal(hasStartedSlotToday(slots, "2026-12-24", Date.parse("2026-12-24T00:30:00+08:00")), false);
  // 09:00: the 01:00 slot already started on the same calendar day.
  assert.equal(hasStartedSlotToday(slots, "2026-12-24", Date.parse("2026-12-24T09:00:00+08:00")), true);
  // 08:00: 10:00 not started, 01:00 started.
  assert.equal(hasStartedSlotToday(slots, "2026-12-24", Date.parse("2026-12-24T08:00:00+08:00")), true);
  // Previous day's 23:50 slot does not count as started today.
  assert.equal(hasStartedSlotToday(slots, "2026-12-24", Date.parse("2026-12-24T00:30:00+08:00")), false);
});
