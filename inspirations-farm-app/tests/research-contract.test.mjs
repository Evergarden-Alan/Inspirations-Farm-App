import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  validateResearchCommand,
  validateResearchDetail,
  validateResearchObjects,
  validateResearchPage,
  validateResearchPreferences,
  validateResearchReceipt,
} from "../src/lib/research-contract.ts";

const contract = JSON.parse(
  readFileSync(new URL("../../personal-core/tests/fixtures/research/contract.json", import.meta.url), "utf8"),
);

function pythonValidate(kind, payload) {
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(new URL("../../personal-core", import.meta.url).pathname)})
from research import contract
payload = json.loads(sys.stdin.read())
getattr(contract, "validate_" + ${JSON.stringify(kind)})(payload)
`;
  execFileSync("python3", ["-B", "-c", script], { input: JSON.stringify(payload), encoding: "utf8" });
}

function pythonRejects(kind, payload) {
  assert.throws(() => pythonValidate(kind, payload));
}

test("shared contract JSON passes both Python and TS validators", () => {
  validateResearchPage(contract.page);
  validateResearchDetail(contract.detail);
  validateResearchPreferences(contract.preferences);
  validateResearchObjects(contract.objects);
  validateResearchReceipt(contract.receipt);
  validateResearchCommand(contract.command);
  for (const kind of ["page", "detail", "preferences", "objects", "receipt", "command"]) {
    pythonValidate(kind, contract[kind]);
  }
});

test("invalid vid, enum, missing field and guide are rejected by both sides", () => {
  const badVid = structuredClone(contract.page);
  badVid.items[0].vid = "not-a-uuid";
  assert.throws(() => validateResearchPage(badVid));
  pythonRejects("page", badVid);

  const badEnum = structuredClone(contract.page);
  badEnum.items[0].status = "nope";
  assert.throws(() => validateResearchPage(badEnum));
  pythonRejects("page", badEnum);

  const missing = structuredClone(contract.page);
  delete missing.items[0].title;
  assert.throws(() => validateResearchPage(missing));
  pythonRejects("page", missing);

  const badDetail = structuredClone(contract.detail);
  badDetail.reading.vid = "00000000-0000-4000-8000-0000000000ff";
  assert.throws(() => validateResearchDetail(badDetail));
  pythonRejects("detail", badDetail);

  const badGuided = structuredClone(contract.detail);
  badGuided.card.guide.blocks[0].refs = [];
  assert.throws(() => validateResearchDetail(badGuided));
  pythonRejects("detail", badGuided);

  const badCommand = structuredClone(contract.command);
  badCommand.payload.stage = true;
  assert.throws(() => validateResearchCommand(badCommand));
  pythonRejects("command", badCommand);

  const extra = structuredClone(contract.command);
  extra.extra = 1;
  assert.throws(() => validateResearchCommand(extra));
  pythonRejects("command", extra);

  const badMode = structuredClone(contract.preferences);
  badMode.config.mix = [60, 20, 19];
  assert.throws(() => validateResearchPreferences(badMode));
  pythonRejects("preferences", badMode);
});
