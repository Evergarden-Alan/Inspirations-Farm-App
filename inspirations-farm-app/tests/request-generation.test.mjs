import assert from "node:assert/strict";
import test from "node:test";
import { createRequestGate } from "../src/lib/request-generation.ts";

test("only the latest request token may commit state", () => {
  const gate = createRequestGate();
  const first = gate.begin();
  const second = gate.begin();
  assert.equal(gate.isLatest(first), false);
  assert.equal(gate.isLatest(second), true);
  gate.cancel();
  assert.equal(gate.isLatest(second), false);
});
