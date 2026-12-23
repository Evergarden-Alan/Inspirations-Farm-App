import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("auth integration exports page/API guards and cookie helpers", () => {
  const authSource = source("../src/lib/auth.ts");
  for (const name of [
    "requirePageAuth",
    "requireApiAuth",
    "requireSameOrigin",
    "guardApi",
    "getClientIp",
    "createSessionCookieValue",
    "setSessionCookie",
    "clearSessionCookie",
    "checkPin",
  ]) {
    assert.match(authSource, new RegExp(`export (async )?function ${name}`));
  }
});

test("Next config emits private no-store and security headers", () => {
  const configSource = source("../next.config.ts");
  assert.match(configSource, /private, no-store/);
  assert.match(configSource, /X-Content-Type-Options/);
  assert.match(configSource, /nosniff/);
  assert.match(configSource, /Referrer-Policy/);
  assert.match(configSource, /frame-ancestors 'none'/);
});

test("env example documents the required auth variables", () => {
  const envSource = source("../.env.example");
  for (const name of [
    "AUTH_SECRET=",
    "AUTH_SESSION_VERSION=",
    "APP_ORIGIN=",
    "UPSTASH_REDIS_REST_URL=",
    "UPSTASH_REDIS_REST_TOKEN=",
  ]) {
    assert.ok(envSource.includes(name), `missing ${name}`);
  }
});
