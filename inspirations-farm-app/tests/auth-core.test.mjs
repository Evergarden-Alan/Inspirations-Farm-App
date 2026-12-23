import test from "node:test";
import assert from "node:assert/strict";

import {
  AuthConfigError,
  SESSION_COOKIE_OPTIONS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createSessionToken,
  encodeRedirectPath,
  isSameOrigin,
  isValidPinFormat,
  pinMatches,
  readAuthConfig,
  resolveClientIp,
  sanitizeReturnTo,
  verifySessionToken,
} from "../src/lib/auth-core.ts";

const config = { secret: "0123456789abcdef0123456789abcdef", version: 1 };

test("session token round-trips and expires after seven days", () => {
  assert.equal(SESSION_COOKIE_NAME, "farm_session");
  assert.equal(SESSION_TTL_SECONDS, 604800);
  assert.deepEqual(
    { httpOnly: SESSION_COOKIE_OPTIONS.httpOnly, secure: SESSION_COOKIE_OPTIONS.secure, sameSite: SESSION_COOKIE_OPTIONS.sameSite, path: SESSION_COOKIE_OPTIONS.path, maxAge: SESSION_COOKIE_OPTIONS.maxAge },
    { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 604800 },
  );
  const token = createSessionToken(1_000, config);
  const parsed = verifySessionToken(token, 1_000, config);
  assert.ok(parsed);
  assert.equal(parsed.iat, 1_000);
  assert.equal(parsed.exp, 1_000 + SESSION_TTL_SECONDS);
  assert.equal(parsed.version, 1);
  assert.ok(parsed.nonce.length >= 16);
  assert.equal(verifySessionToken(token, 1_000 + SESSION_TTL_SECONDS, config), null);
  assert.equal(verifySessionToken(token, 1_001, { ...config, version: 2 }), null);
  assert.equal(verifySessionToken(`${token}x`, 1_000, config), null);
  assert.equal(verifySessionToken("not-a-token", 1_000, config), null);
});

test("auth config requires a >=32-byte secret and a positive integer version", () => {
  assert.throws(() => readAuthConfig({ AUTH_SECRET: "short" }), AuthConfigError);
  assert.throws(() => readAuthConfig({ AUTH_SECRET: config.secret, AUTH_SESSION_VERSION: "0" }), AuthConfigError);
  assert.deepEqual(readAuthConfig({ AUTH_SECRET: config.secret }), { secret: config.secret, version: 1 });
  assert.deepEqual(readAuthConfig({ AUTH_SECRET: config.secret, AUTH_SESSION_VERSION: "3" }), { secret: config.secret, version: 3 });
});

test("PIN format is 4-6 digits and comparison is fail-closed", () => {
  assert.equal(isValidPinFormat("1234"), true);
  assert.equal(isValidPinFormat("123456"), true);
  assert.equal(isValidPinFormat("123"), false);
  assert.equal(isValidPinFormat("1234567"), false);
  assert.equal(isValidPinFormat("12a4"), false);
  assert.equal(pinMatches("1234", "1234"), true);
  assert.equal(pinMatches("1234", "9999"), false);
  assert.equal(pinMatches("1234", undefined), false);
  assert.equal(pinMatches("1234", "not-a-pin"), false);
});

test("returnTo rejects open-redirect and encoded bypasses", () => {
  for (const good of ["/", "/inspirations?tab=open", "/jottings", "/inspirations#top"]) {
    assert.equal(sanitizeReturnTo(good), good);
  }
  for (const bad of [
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "/%5Cevil.example",
    "/%2F%2Fevil.example",
    "/%252F%252Fevil.example",
    "javascript:alert(1)",
    "/login",
    "/api/github",
    "/bad\u0000path",
    "",
    null,
  ]) {
    assert.equal(sanitizeReturnTo(bad), "/");
  }
});

test("same-origin check compares normalized origins", () => {
  assert.equal(isSameOrigin("http://localhost:3100", "http://localhost:3100/"), true);
  assert.equal(isSameOrigin("http://localhost:3100.evil.example", "http://localhost:3100"), false);
  assert.equal(isSameOrigin(null, "http://localhost:3100"), false);
  assert.equal(isSameOrigin("not a url", "http://localhost:3100"), false);
});

test("client IP trust requires explicit proxy configuration", () => {
  const headers = { realIp: "203.0.113.5", forwardedFor: "203.0.113.6" };
  assert.equal(resolveClientIp(headers, {}), "unknown");
  assert.equal(resolveClientIp(headers, { VERCEL: "1" }), "203.0.113.5");
  assert.equal(
    resolveClientIp({ forwardedFor: "203.0.113.6, 10.0.0.1" }, { TRUST_PROXY_IP_HEADERS: "1" }),
    "203.0.113.6",
  );
  assert.equal(resolveClientIp({ forwardedFor: "  " }, { TRUST_PROXY_IP_HEADERS: "1" }), "unknown");
});

test("returnTo length is bounded consistently with the unlock body", () => {
  const allowed = "/" + "a".repeat(255);
  assert.equal(sanitizeReturnTo(allowed), allowed);
  assert.equal(sanitizeReturnTo("/" + "a".repeat(256)), "/");
});

test("redirect targets percent-encode non-ASCII paths", () => {
  assert.equal(encodeRedirectPath("/中文"), "/%E4%B8%AD%E6%96%87");
  assert.equal(encodeRedirectPath("/inspirations?tab=open"), "/inspirations?tab=open");
  assert.equal(
    encodeRedirectPath("/中文?q=值#段"),
    "/%E4%B8%AD%E6%96%87?q=%E5%80%BC#%E6%AE%B5",
  );
});
