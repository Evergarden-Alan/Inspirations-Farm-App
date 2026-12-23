import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const BODY_OR_GITHUB_ACCESS = /request\.(?:json|formData)\(|request\.nextUrl|readLimitedBody\(|listInspirationsWithContent\(|getDailyJournal\(|getRawFile\(/;

for (const file of [
  "../src/app/api/daily/route.ts",
  "../src/app/api/github/route.ts",
  "../src/app/api/attachment/route.ts",
]) {
  test(`${file} guards GET before data access`, () => {
    const source = read(file);
    assert.ok(!source.includes("validatePin"));
    const start = source.indexOf("export async function GET");
    assert.ok(start >= 0, "missing GET");
    const nextExport = source.indexOf("\nexport async function ", start + 1);
    const body = source.slice(start, nextExport === -1 ? undefined : nextExport);
    const guardIndex = body.indexOf("guardApi(");
    assert.ok(guardIndex >= 0, "GET missing guardApi");
    const busyAccess = BODY_OR_GITHUB_ACCESS.exec(body);
    assert.ok(busyAccess === null || guardIndex < busyAccess.index, "GET access appears before guardApi");
  });
}

test("attachment GET is private, no-store", () => {
  const source = read("../src/app/api/attachment/route.ts");
  assert.ok(source.includes('"private, no-store"'));
  assert.ok(!source.includes("max-age=86400"));
});
