import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const rootRead = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("READMEs describe current routes, auth, writes, logical day, external Hermes and Sentry reality", () => {
  for (const source of [read("../README.md"), rootRead("README.md"), rootRead("README.zh-CN.md")]) {
    assert.match(source, /\/api\/operations/);
    assert.match(source, /04:00/);
    assert.match(source, /Hermes/);
    assert.match(source, /Sentry/);
    assert.match(source, /console|控制台/i);
    assert.ok(!source.includes("CRON_SECRET"));
    assert.ok(!source.includes("/api/cron/rollover"));
    assert.ok(!source.includes("app_pin"));
    assert.ok(/恢复|recovery/i.test(source));
  }
});

test("env example matches session/Upstash/Auth and removes cron secret", () => {
  const env = read("../.env.example");
  assert.ok(!env.includes("CRON_SECRET"));
  for (const name of [
    "AUTH_SECRET",
    "AUTH_SESSION_VERSION",
    "APP_ORIGIN",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "GITHUB_PAT",
    "REPO_OWNER",
    "REPO_NAME",
    "TEST_GITHUB_PAT",
    "RUN_GITHUB_INTEGRATION",
  ]) {
    assert.ok(env.includes(name), `missing ${name}`);
  }
  assert.match(env, /04:00|logical day|逻辑日/i);
});

test("CLAUDE and CI reflect the phase 0-4 architecture", () => {
  const claude = read("../CLAUDE.md");
  assert.match(claude, /\/api\/operations/);
  assert.match(claude, /04:00/);
  assert.match(claude, /progress\.txt/);
  assert.match(claude, /lessons\.md/);
  assert.ok(!claude.includes("dashboard-content.tsx"));
  assert.ok(!claude.includes("syncCompletedIdeas"));
  const ci = rootRead(".github/workflows/ci.yml");
  assert.match(ci, /npm test/);
  assert.match(ci, /run typecheck/);
  assert.match(ci, /run lint/);
  assert.match(ci, /run build/);
  assert.match(ci, /unittest discover -s ops\/hermes/);
  assert.match(ci, /permissions:\n  contents: read/);
  assert.match(ci, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(ci, /actions\/setup-node@[0-9a-f]{40}/);
  assert.match(ci, /actions\/setup-python@[0-9a-f]{40}/);
});
