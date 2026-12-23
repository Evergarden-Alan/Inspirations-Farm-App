import assert from "node:assert/strict";
import test from "node:test";
import { parseBeijingTime } from "../src/lib/time.ts";

test("impossible Beijing dates do not normalize into the next month", () => {
  assert.equal(parseBeijingTime("2026-02-30 12:00:00").getTime(), 0);
  assert.equal(parseBeijingTime("2026-13-01-120000").getTime(), 0);
  assert.equal(parseBeijingTime("2026-02-28 12:00:00").toISOString(), "2026-02-28T04:00:00.000Z");
});
