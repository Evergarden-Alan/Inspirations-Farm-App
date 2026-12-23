import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("POST /api/operations validates session, same-origin, bounded body and error mapping", () => {
  const route = read("../src/app/api/operations/route.ts");
  assert.match(route, /guardApi\(request,\s*\{\s*mutation:\s*true\s*\}\)/);
  assert.match(route, /readLimitedBody\(request,\s*OPERATION_BODY_MAX_BYTES\)/);
  assert.match(route, /executeOperation/);
  assert.match(route, /error instanceof OperationError/);
  assert.match(route, /pending_verification/);
  assert.match(route, /Cache-Control/);
});

test("GET /api/operations/[operationId] accepts only authenticated status lookups", () => {
  const route = read("../src/app/api/operations/[operationId]/route.ts");
  assert.match(route, /guardApi\(request\)/);
  assert.match(route, /getOperationStatus/);
  assert.match(route, /INVALID_OPERATION_ID/);
});

test("legacy mutation handlers are removed and only GET remains", () => {
  for (const [file, allow] of [
    ["../src/app/api/daily/route.ts", ["GET"]],
    ["../src/app/api/github/route.ts", ["GET"]],
    ["../src/app/api/attachment/route.ts", ["GET"]],
  ]) {
    const source = read(file);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal(new RegExp(`export async function ${method}\\b`).test(source), false, `${file} still exports ${method}`);
    }
    for (const method of allow) {
      assert.match(source, new RegExp(`export async function ${method}\\b`));
    }
  }
});

test("attachment helper no longer exposes multipart upload path", () => {
  const source = read("../src/app/api/attachment/route.ts");
  assert.ok(!source.includes("formData()"));
  assert.ok(!source.includes("createBinaryFile"));
});
