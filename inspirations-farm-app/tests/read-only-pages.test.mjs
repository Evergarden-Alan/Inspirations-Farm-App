import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every workspace page authenticates before loading data", () => {
  for (const [file, returnTo, loader] of [
    ["../src/app/(workspace)/page.tsx", "/", "loadTodayWorkspace"],
    ["../src/app/(workspace)/inspirations/page.tsx", "/inspirations", "getInspirations"],
    ["../src/app/(workspace)/jottings/page.tsx", "/jottings", "loadJottingsWorkspace"],
  ]) {
    const source = read(file);
    const authIndex = source.indexOf(`requirePageAuth("${returnTo}")`);
    const loaderIndex = source.indexOf(`${loader}(`);
    assert.ok(authIndex >= 0, `${file} missing requirePageAuth("${returnTo}")`);
    assert.ok(loaderIndex > authIndex, `${file} calls loader before auth`);
  }
});

test("GET workspace loader never reads all inspirations or reconciles writes", () => {
  const loader = read("../src/lib/dashboard-loader.ts");
  assert.ok(!loader.includes("getInspirations"));
  assert.ok(!loader.includes("syncCompletedIdeas"));
  assert.ok(!loader.includes("syncIdeasState"));
  assert.match(loader, /getTodos\(date\)/);
});

test("data layer no longer exposes GET reconciliation helper", () => {
  const data = read("../src/lib/data.ts");
  assert.ok(!data.includes("syncCompletedIdeas"));
});
