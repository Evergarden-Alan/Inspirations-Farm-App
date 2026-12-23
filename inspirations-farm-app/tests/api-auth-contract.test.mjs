import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const BODY_OR_GITHUB_ACCESS = /request\.(?:json|formData)\(|readLimitedBody\(|listInspirationsWithContent\(|getDailyJournal\(|createInspiration\(|deleteFile\(|updateFileStatus\(|archiveInspiration\(|appendInspirationPatch\(|syncIdeasState\(|createBinaryFile\(|getRawFile\(/;

for (const route of [
  ["../src/app/api/daily/route.ts", ["GET", "POST", "PUT", "PATCH", "DELETE"]],
  ["../src/app/api/github/route.ts", ["GET", "POST", "PUT", "PATCH", "DELETE"]],
  ["../src/app/api/attachment/route.ts", ["GET", "POST"]],
]) {
  const [file, methods] = route;
  test(`${file} guards every handler before body or GitHub access`, () => {
    const source = read(file);
    assert.ok(!source.includes("validatePin"));
    for (const method of methods) {
      const start = source.indexOf(`export async function ${method}`);
      assert.ok(start >= 0, `missing ${method}`);
      const nextExport = source.indexOf("\nexport async function ", start + 1);
      const body = source.slice(start, nextExport === -1 ? undefined : nextExport);
      const guardIndex = body.indexOf("guardApi(");
      assert.ok(guardIndex >= 0, `${method} missing guardApi`);
      const busyAccess = BODY_OR_GITHUB_ACCESS.exec(body);
      assert.ok(
        busyAccess === null || guardIndex < busyAccess.index,
        `${method} body/GitHub access appears before guardApi`,
      );
      if (method !== "GET") assert.match(body, /guardApi\(request,\s*\{\s*mutation:\s*true\s*\}\)/);
    }
  });
}

test("attachment GET is private, no-store", () => {
  const source = read("../src/app/api/attachment/route.ts");
  assert.ok(source.includes('"private, no-store"'));
  assert.ok(!source.includes("max-age=86400"));
});
