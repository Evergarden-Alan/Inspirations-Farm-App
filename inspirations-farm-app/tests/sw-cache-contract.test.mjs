import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("service worker caches only allowlisted static resources", () => {
  const sw = read("../public/sw.js");
  assert.match(sw, /inspirations-farm-static-v4/);
  assert.match(sw, /"\/offline\.html"/);
  assert.ok(!sw.includes('PRECACHE = ["/",'));
  assert.ok(!sw.includes('"/"'));
  assert.match(sw, /_next\/static\//);
  assert.match(sw, /caches\.keys\(\)/);
  assert.match(sw, /caches\.delete/);
  assert.match(sw, /request\.mode === "navigate"/);
  assert.match(sw, /offline\.html/);
});

test("offline page contains no private content", () => {
  const offline = read("../public/offline.html");
  assert.match(offline, /离线/);
  assert.ok(!offline.includes("Render fixture"));
  assert.ok(!offline.includes("/api/"));
});
