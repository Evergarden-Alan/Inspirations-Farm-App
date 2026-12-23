import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("unlock route enforces same-origin, limited body and fail-closed rate limiting", () => {
  const unlock = source("../src/app/api/auth/unlock/route.ts");
  assert.match(unlock, /requireSameOrigin\(request\)/);
  assert.match(unlock, /const MAX_UNLOCK_BODY_BYTES = 512;/);
  assert.match(unlock, /readLimitedBody\(request,\s*MAX_UNLOCK_BODY_BYTES\)/);
  assert.match(unlock, /reserveLoginAttempt/);
  assert.match(unlock, /json\(\s*429,/);
  assert.match(unlock, /json\(\s*503,/);
  assert.match(unlock, /setSessionCookie/);
  assert.match(unlock, /isValidPinFormat/);
});

test("logout route only accepts POST and clears the session cookie", () => {
  const logout = source("../src/app/api/auth/logout/route.ts");
  assert.match(logout, /export async function POST/);
  assert.match(logout, /requireSameOrigin/);
  assert.match(logout, /clearSessionCookie/);
  assert.match(logout, /Location.*\/login/);
});

test("login page is public and renders the required form labels", () => {
  const page = source("../src/app/login/page.tsx");
  const form = source("../src/app/login/login-form.tsx");
  assert.match(page, /sanitizeReturnTo/);
  assert.match(form, /农场密钥/);
  assert.match(form, /进入农场/);
  assert.match(form, /returnTo/);
});
