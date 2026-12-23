import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("api helper exposes operation calls and only retries GET requests", () => {
  const api = read("../src/lib/api.ts");
  assert.match(api, /export async function apiOperation/);
  assert.match(api, /export async function getOperationStatus/);
  assert.match(api, /\/api\/operations/);
  assert.match(api, /method === "GET"/);
  assert.match(api, /retryOnNetworkError/);
  assert.match(api, /pending_verification/);
});

test("UI components write only through apiOperation", () => {
  for (const file of [
    "../src/components/app-shell/capture-fab.tsx",
    "../src/features/inspirations/inspiration-feed.tsx",
    "../src/features/jottings/jottings-card.tsx",
    "../src/features/daily/daily-dashboard.tsx",
  ]) {
    const source = read(file);
    assert.ok(!/method:\s*["'](?:POST|PUT|PATCH|DELETE)["']/.test(source), `${file} still sends direct mutation method`);
  }
  assert.match(read("../src/components/app-shell/capture-fab.tsx"), /apiOperation\(\s*"createInspiration"/);
  assert.match(read("../src/features/inspirations/inspiration-feed.tsx"), /apiOperation\(\s*"appendInspirationPatch"/);
  assert.match(read("../src/features/jottings/jottings-card.tsx"), /apiOperation\(\s*"attachImage"/);
  assert.match(read("../src/features/daily/daily-dashboard.tsx"), /apiOperation\(\s*"updateDaily"/);
  assert.match(read("../src/features/daily/daily-dashboard.tsx"), /apiOperation\(\s*"saveFocusSession"/);
});
