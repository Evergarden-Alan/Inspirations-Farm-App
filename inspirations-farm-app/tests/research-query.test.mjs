import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_RESEARCH_QUERY,
  mergePage,
  parseResearchQuery,
  researchDetailUrl,
  researchPageUrl,
  researchReceiptUrl,
} from "../src/features/research/query.ts";

const WID = "10000000-0000-4000-8000-000000000001";
const VID = "20000000-0000-4000-8000-000000000001";
const OID = "40000000-0000-4000-8000-000000000001";

test("query parsing uses IDs, rejects bad values and keeps linked oid requirement", () => {
  assert.deepEqual(parseResearchQuery(new URLSearchParams("")), EMPTY_RESEARCH_QUERY);
  const parsed = parseResearchQuery(new URLSearchParams(`view=active&wid=${WID}&vid=${VID}`));
  assert.equal(parsed.view, "active");
  assert.equal(parsed.wid, WID);
  assert.equal(parsed.vid, VID);
  assert.equal(parsed.view, "active");
  assert.deepEqual(parseResearchQuery(new URLSearchParams("view=linked&oid=" + OID)).oid, OID);
  assert.deepEqual(parseResearchQuery(new URLSearchParams("view=linked&wid=" + WID)).view, "brief");
  assert.equal(parseResearchQuery(new URLSearchParams("view=nope")).view, "brief");
  assert.equal(parseResearchQuery(new URLSearchParams("wid=javascript:alert(1)")).wid, null);
  assert.equal(parseResearchQuery(new URLSearchParams("wid=" + WID + "&wid=" + WID)).wid, null);
});

test("page/detail/receipt URLs only carry whitelisted fields", () => {
  assert.equal(researchPageUrl({ ...EMPTY_RESEARCH_QUERY, view: "brief" }), "/api/research?view=brief");
  assert.equal(researchPageUrl({ ...EMPTY_RESEARCH_QUERY, view: "linked", oid: OID }), `/api/research?view=linked&oid=${OID}`);
  assert.equal(researchPageUrl({ ...EMPTY_RESEARCH_QUERY, view: "saved" }, "cursor"), "/api/research?view=saved&cursor=cursor");
  assert.equal(researchDetailUrl(WID), `/api/research/works/${WID}`);
  assert.equal(researchDetailUrl(WID, { vid: VID, snapshot: "a".repeat(64) }),
    `/api/research/works/${WID}?vid=${VID}&snapshot=${"a".repeat(64)}`);
  assert.equal(researchReceiptUrl(OID), `/api/research/operations/${OID}`);
});

test("mergePage drops stale page snapshots instead of concatenating", () => {
  const first = { snapshot: "a".repeat(64), items: [{ wid: WID, vid: VID }], next: "next" };
  const next = { snapshot: "a".repeat(64), items: [{ wid: WID, vid: VID }, { wid: WID, vid: "x" }], next: null };
  assert.equal(mergePage(first, next).items.length, 2);
  assert.equal(mergePage(first, { ...next, snapshot: "b".repeat(64) }), null);
  assert.equal(mergePage(null, next), next);
});
