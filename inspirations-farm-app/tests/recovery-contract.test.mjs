import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("recovery drill script isolates synthetic vault and verifies notes, ids, media and no automation", () => {
  const output = execFileSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./tests/register-hooks.mjs",
    "../scripts/recovery-drill.mjs",
  ], { encoding: "utf8" });
  assert.match(output, /recovery-drill: passed/);
  assert.ok(!output.includes("PRIVATE_SECRET_SHOULD_NOT_APPEAR"));
});

test("recovery documentation covers degrade modes and restore boundaries", () => {
  const doc = read("../../docs/plan/inspirations-farm-v2/recovery.md");
  for (const phrase of ["模型", "供应商", "后台", "网络", "桌面关机", "pending_verification", "Hermes", "Git 历史", "草稿", "授权"]) {
    assert.ok(doc.includes(phrase), `missing ${phrase}`);
  }
});

test("application has no built-in scheduler or model dependency in baseline", () => {
  const pkg = JSON.parse(read("../package.json"));
  const deps = JSON.stringify(pkg.dependencies);
  assert.ok(!deps.includes("@sentry/nextjs"));
  assert.ok(!/anthropic|openai|ai\/sdk/i.test(deps));
  const routeFiles = execFileSync("find", ["src/app", "-type", "f", "-name", "route.ts"], { encoding: "utf8" });
  assert.ok(!routeFiles.includes("/cron/"));
  assert.ok(!existsSync(new URL("../vercel.json", import.meta.url)));
  assert.match(read("../../ops/hermes/test_rollover.py"), /provider_failure/);
  assert.match(read("../../ops/hermes/farm_rollover.py"), /OPENCODE_GO_API_KEY|模型配置不可用/);
});

test("recovery drill copies exact documented vault paths only", () => {
  const script = read("../../scripts/recovery-drill.mjs");
  assert.match(script, /"Journal\/Daily"/);
  assert.match(script, /"Assets\/Sources"/);
  assert.match(script, /Journal\/Private/);
  assert.match(script, /Assets\/Other/);
});
