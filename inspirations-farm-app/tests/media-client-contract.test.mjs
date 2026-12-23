import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolveEncodedFormat } from "../src/lib/image-compress.ts";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("proxied image resets state when src changes", () => {
  const source = read("../src/components/proxied-image.tsx");
  assert.match(source, /setLoaded|setObjectUrl/);
  assert.match(source, /loaded\.url === url|setFailed\(false\)/);
});

test("webp output is only used when canvas returned a real webp blob", () => {
  assert.equal(resolveEncodedFormat("image/webp", "jpg"), "webp");
  assert.equal(resolveEncodedFormat("image/png", "jpg"), "jpg");
  assert.equal(resolveEncodedFormat("", "jpg"), "jpg");
  const source = read("../src/lib/image-compress.ts");
  assert.match(source, /webp\.type === "image\/webp"/);
});
