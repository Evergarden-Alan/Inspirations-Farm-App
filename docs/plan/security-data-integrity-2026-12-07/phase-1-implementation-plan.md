# Phase 1: Server Sessions and Read-Only Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `inspirations-farm-app` 中把 PIN 覆盖层替换为服务端签名会话、持久登录限流、逐页面/API 鉴权、只读 GET、静态资源 allowlist Service Worker 与安全响应头。

**Architecture:** 纯逻辑放在 `src/lib/auth-core.ts` 与 `src/lib/login-rate-limit.ts`，Next 集成放在 `src/lib/auth.ts`；`/login` 为公共页面，`/api/auth/unlock` 与 `/api/auth/logout` 是唯一公共鉴权接口；所有 workspace 页面与 API 在读取数据或正文前独立鉴权；Service Worker 只缓存静态 allowlist，离线只返回公共 `offline.html`。

**Tech Stack:** Node.js >=22.12.0、Next.js 16.5.0 App Router、React 19.2.4、TypeScript、Node `node:test`、Playwright 1.65.2、Upstash Redis REST（仅标准 `fetch`，不新增依赖）。

**Spec:** `docs/plan/security-data-integrity-2026-12-07/02-design.md` §5–6、`docs/plan/inspirations-farm-v2/02-contracts.md`、`04-acceptance.md` V01–V02、`07-s0-handoff.md`。

## Global Constraints

- 当前状态：**计划稿，未授权实施 S1**。开始 Task 1 前必须获得用户对本计划的明确复核与实施授权。
- 分支固定使用 `fix/security-data-integrity`，起点不得早于 S0 完成提交；不创建 worktree，不改写历史。
- 用户已授权自动提交与推送：每个 Task 的最后一个 Step 完成后执行该 Task 的 `git commit` 与 `git push`；不跳过验证直接提交。
- 只使用隔离测试仓库 `inspirations-farm-test-vault` 与 `.env.test.local` 中的 `TEST_*` 变量；不得读取或写入真实 vault。
- 不新增运行时 npm 依赖；不安装新的系统包。若实现必须新增依赖，停止并请求确认。
- 不实现 S2 的 GraphQL 统一写入、路径白名单、YAML 校验或资源 API；S1 只移除 GET 写入并保护现有路由。旧 Contents API 写路径仍保留到 S2，但必须经过会话与同源校验。
- 不实现完整 CSP；本阶段只加入 `frame-ancestors 'none'`，完整 nonce/hash CSP 单独验证。
- 不修改 Vercel 云配置、域名、环境变量或部署；部署前 Vercel WAF IP 规则与真实 Upstash 配置另行确认。
- 日志只记录 requestId、结果类别与计数器状态；不得记录 PIN、会话 token/签名、Cookie 或请求正文。
- 每个命令从仓库根开始或使用绝对 `--prefix`；不要依赖 `cd` 后的持久工作目录。
- 完成后将 `passed / failed / not-run` 追加到 `docs/plan/security-data-integrity-2026-12-07/04-verification.md`，并在 `docs/plan/inspirations-farm-v2/` 新建日期+工作包报告；不覆写历史记录。

## Review Focus

1. **未认证请求不触发 GitHub 读取或写入**：`/`、`/inspirations`、`/jottings`、所有 `/api/*`（除 `/api/auth/unlock`）在未带有效 Cookie 时必须只返回重定向或 401，且不能调用 `loadTodayWorkspace()`、`getInspirations()` 或 `getDailyJournal()`。对应测试：Task 5/6 的 route 校验与 Task 9 的 E2E 401/重定向与无私人标记断言。
2. **登录限流在持久存储缺失或不可用时失败关闭**：缺 `UPSTASH_REDIS_REST_URL/TOKEN`、网络错误、Store 5xx 时 `/api/auth/unlock` 必须返回 503 而不是继续比对 PIN；5 次 IP 失败与 10 次全局失败都返回 429 + `Retry-After`。对应测试：Task 2 的 unit tests 与 Task 9 的 429/503 E2E。
3. **returnTo 与 Cookie 属性不可被绕过**：`//evil`、`/\evil`、`/%5Cevil`、`/%2F%2Fevil`、`https://evil`、控制字符都回退 `/`；会话 Cookie 必须 `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`。对应测试：Task 1 unit tests、Task 9 cookie 属性断言。
4. **旧版私人缓存与本地 PIN 在升级后不能复活**：SW 新版本激活必须删除 `inspirations-farm-v3`（含旧 `/`、RSC、`/api/` 缓存），离线导航只显示公共 `offline.html`，且页面不再读取 `localStorage.app_pin`。对应测试：Task 7 的旧 PIN 清理测试与 Task 9 的 SW 升级/离线 E2E。
5. **并发/重复提交与同源边界**：同一 IP 并发登录不能因内存 Map 丢失计数；跨站或缺少 `Origin` 的 unlock/mutation 必须 403，已有有效会话访问 API 不受登录失败计数影响。对应测试：Task 2 的持久 store 测试、Task 9 的 Origin/已登录会话与失败后重试 E2E。

---

## Task 1: Session, PIN and returnTo Core

**Files:**
- Create: `inspirations-farm-app/src/lib/auth-core.ts`
- Create: `inspirations-farm-app/tests/auth-core.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: none.
- Produces: `SESSION_COOKIE_NAME`, `SESSION_TTL_SECONDS`, `SESSION_COOKIE_OPTIONS`, `AuthConfigError`, `readAuthConfig(env?)`, `createSessionToken(nowSeconds?, config?)`, `verifySessionToken(token, nowSeconds?, config?)`, `isValidPinFormat(value)`, `pinMatches(provided, expected)`, `sanitizeReturnTo(value)`, `isSameOrigin(origin, expectedOrigin)`.

- [ ] **Step 1: Write the failing unit test**

Create `inspirations-farm-app/tests/auth-core.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import {
  AuthConfigError,
  SESSION_COOKIE_OPTIONS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createSessionToken,
  isSameOrigin,
  isValidPinFormat,
  pinMatches,
  readAuthConfig,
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/auth-core.test.mjs`

Expected: FAIL because `../src/lib/auth-core.ts` does not exist.

- [ ] **Step 3: Write the minimal implementation**

Create `inspirations-farm-app/src/lib/auth-core.ts`:

```ts
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "farm_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_TTL_SECONDS,
};

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

export interface SessionPayload {
  iat: number;
  exp: number;
  nonce: string;
  version: number;
}

export interface AuthConfig {
  secret: string;
  version: number;
}

export function readAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const secret = env.AUTH_SECRET ?? "";
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new AuthConfigError("AUTH_SECRET must be at least 32 bytes");
  }
  const version = Number(env.AUTH_SESSION_VERSION ?? "1");
  if (!Number.isInteger(version) || version < 1) {
    throw new AuthConfigError("AUTH_SESSION_VERSION must be a positive integer");
  }
  return { secret, version };
}

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function createSessionToken(
  nowSeconds: number = Math.floor(Date.now() / 1000),
  config: AuthConfig = readAuthConfig(),
): string {
  const payload: SessionPayload = {
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS,
    nonce: randomBytes(16).toString("base64url"),
    version: config.version,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, config.secret)}`;
}

export function verifySessionToken(
  token: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  config: AuthConfig = readAuthConfig(),
): SessionPayload | null {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSignature] = parts;
  const expectedSignature = sign(encoded, config.secret);
  const provided = Buffer.from(providedSignature, "utf8");
  const expected = Buffer.from(expectedSignature, "utf8");
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const payload = parsed as Partial<SessionPayload>;
  if (
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    typeof payload.nonce !== "string" ||
    payload.nonce.length < 16 ||
    !Number.isInteger(payload.version)
  ) {
    return null;
  }
  if (payload.version !== config.version) return null;
  if (payload.exp !== payload.iat! + SESSION_TTL_SECONDS) return null;
  if (payload.exp! <= nowSeconds) return null;
  if (payload.iat! > nowSeconds + 60) return null;
  return {
    iat: payload.iat!,
    exp: payload.exp!,
    nonce: payload.nonce,
    version: payload.version,
  };
}

export function isValidPinFormat(value: unknown): value is string {
  return typeof value === "string" && /^\d{4,6}$/.test(value);
}

export function pinMatches(provided: unknown, expected: string | undefined): boolean {
  if (!isValidPinFormat(provided) || !isValidPinFormat(expected)) return false;
  const left = Buffer.from(provided, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

export function sanitizeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return "/";
  let decoded = value;
  for (let index = 0; index < 3; index += 1) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return "/";
    }
    if (decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded) || decoded.startsWith("//")) {
      return "/";
    }
  }
  try {
    const parsed = new URL(value, "https://app.invalid");
    if (parsed.origin !== "https://app.invalid") return "/";
  } catch {
    return "/";
  }
  if (value.startsWith("/login") || value.startsWith("/api/")) return "/";
  return value;
}

export function isSameOrigin(origin: string | null, expectedOrigin: string): boolean {
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(expectedOrigin).origin;
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/auth-core.test.mjs`

Expected: PASS (5 tests).

- [ ] **Step 5: Run the existing unit suite and commit**

Run: `npm --prefix inspirations-farm-app test`

Expected: PASS（既有 59 + 新增 5）。

```bash
git add inspirations-farm-app/src/lib/auth-core.ts inspirations-farm-app/tests/auth-core.test.mjs
git commit -m "feat(auth): add signed session and returnTo core" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

Update `inspirations-farm-app/progress.txt` `Done` with this task before committing if needed.

---

## Task 2: Persistent Login Rate Limiter and Mock Store

**Files:**
- Create: `inspirations-farm-app/src/lib/login-rate-limit.ts`
- Create: `inspirations-farm-app/tests/login-rate-limit.test.mjs`
- Create: `inspirations-farm-app/tests/support/mock-upstash-server.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: none.
- Produces: `LOGIN_WINDOW_MS`, `LOGIN_IP_LIMIT`, `LOGIN_GLOBAL_LIMIT`, `RateLimitUnavailableError`, `reserveLoginAttempt(ip, options?) -> Promise<{ allowed: boolean; retryAfterSeconds: number }>`, `releaseLoginAttempt(ip, options?) -> Promise<void>`; mock server exposes `GET /__health`, `POST /__reset`, `POST /__fail` (`{ "fail": true|false }`), `POST /pipeline`.

- [ ] **Step 1: Write the failing rate-limit unit test**

Create `inspirations-farm-app/tests/login-rate-limit.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import {
  LOGIN_GLOBAL_LIMIT,
  LOGIN_IP_LIMIT,
  LOGIN_WINDOW_MS,
  RateLimitUnavailableError,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from "../src/lib/login-rate-limit.ts";

const env = {
  UPSTASH_REDIS_REST_URL: "https://upstash.invalid",
  UPSTASH_REDIS_REST_TOKEN: "test-token",
};

function responseWith(result) {
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function createFakeFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (responses.length === 0) throw new Error("unexpected fetch");
    return responses.shift();
  };
  return { calls, fetchImpl };
}

test("constants match the approved login limits", () => {
  assert.equal(LOGIN_WINDOW_MS, 15 * 60 * 1000);
  assert.equal(LOGIN_IP_LIMIT, 5);
  assert.equal(LOGIN_GLOBAL_LIMIT, 10);
});

test("missing Upstash configuration fails closed", async () => {
  await assert.rejects(
    () => reserveLoginAttempt("203.0.113.10", { env: {} }),
    (error) => error instanceof RateLimitUnavailableError,
  );
});

test("a blocked IP returns retryAfter from the stored window and does not increment", async () => {
  const { calls, fetchImpl } = createFakeFetch([
    responseWith([{ result: "5" }, { result: 60000 }, { result: "2" }, { result: 30000 }]),
  ]);
  const reservation = await reserveLoginAttempt("203.0.113.10", { env, fetchImpl });
  assert.deepEqual(reservation, { allowed: false, retryAfterSeconds: 60 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body[0], ["GET", "auth:login:fail:ip:203.0.113.10"]);
});

test("global limit blocks a fresh IP and an allowed attempt increments both counters", async () => {
  const blocked = createFakeFetch([
    responseWith([{ result: null }, { result: -2 }, { result: "10" }, { result: 120000 }]),
  ]);
  assert.deepEqual(
    await reserveLoginAttempt("203.0.113.11", { env, fetchImpl: blocked.fetchImpl }),
    { allowed: false, retryAfterSeconds: 120 },
  );

  const allowed = createFakeFetch([
    responseWith([{ result: null }, { result: -2 }, { result: "1" }, { result: 5000 }]),
    responseWith([{ result: "1" }, { result: "1" }, { result: "2" }, { result: "1" }]),
  ]);
  assert.deepEqual(
    await reserveLoginAttempt("203.0.113.12", { env, fetchImpl: allowed.fetchImpl }),
    { allowed: true, retryAfterSeconds: 0 },
  );
  assert.deepEqual(allowed.calls[1].body, [
    ["INCR", "auth:login:fail:ip:203.0.113.12"],
    ["PEXPIRE", "auth:login:fail:ip:203.0.113.12", LOGIN_WINDOW_MS],
    ["INCR", "auth:login:fail:global"],
    ["PEXPIRE", "auth:login:fail:global", LOGIN_WINDOW_MS],
  ]);
});

test("store errors and malformed payloads fail closed; release decrements both keys", async () => {
  const failing = async () => new Response("down", { status: 503 });
  await assert.rejects(
    () => reserveLoginAttempt("203.0.113.13", { env, fetchImpl: failing }),
    (error) => error instanceof RateLimitUnavailableError,
  );

  const { calls, fetchImpl } = createFakeFetch([
    responseWith([{ result: "0" }, { result: "0" }]),
  ]);
  await releaseLoginAttempt("203.0.113.13", { env, fetchImpl });
  assert.deepEqual(calls[0].body, [
    ["DECR", "auth:login:fail:ip:203.0.113.13"],
    ["DECR", "auth:login:fail:global"],
  ]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/login-rate-limit.test.mjs`

Expected: FAIL because `login-rate-limit.ts` does not exist.

- [ ] **Step 3: Write the minimal implementation**

Create `inspirations-farm-app/src/lib/login-rate-limit.ts`:

```ts
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_IP_LIMIT = 5;
export const LOGIN_GLOBAL_LIMIT = 10;
const GLOBAL_KEY = "auth:login:fail:global";

export class RateLimitUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitUnavailableError";
  }
}

type FetchLike = typeof fetch;
type RedisCommand = Array<string | number>;

interface UpstashConfig {
  url: string;
  token: string;
}

function readConfig(env: NodeJS.ProcessEnv): UpstashConfig {
  const url = env.UPSTASH_REDIS_REST_URL?.replace(/\/+$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new RateLimitUnavailableError("Login rate limit store is not configured");
  return { url, token };
}

async function pipeline(
  commands: RedisCommand[],
  fetchImpl: FetchLike,
  config: UpstashConfig,
): Promise<unknown[]> {
  let response: Response;
  try {
    response = await fetchImpl(`${config.url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands),
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
  } catch (error) {
    throw new RateLimitUnavailableError(error instanceof Error ? error.message : "Rate limit store unreachable");
  }
  if (!response.ok) throw new RateLimitUnavailableError(`Rate limit store HTTP ${response.status}`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new RateLimitUnavailableError("Rate limit store returned invalid JSON");
  }
  if (!Array.isArray(payload)) throw new RateLimitUnavailableError("Rate limit store returned invalid payload");
  return payload.map((entry) => {
    if (!entry || typeof entry !== "object" || "error" in entry) {
      throw new RateLimitUnavailableError("Rate limit store command failed");
    }
    return (entry as { result?: unknown }).result;
  });
}

function ipKey(ip: string): string {
  return `auth:login:fail:ip:${ip}`;
}

function numberOrZero(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export interface LoginAttemptReservation {
  allowed: boolean;
  retryAfterSeconds: number;
}

export async function reserveLoginAttempt(
  ip: string,
  options: { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv } = {},
): Promise<LoginAttemptReservation> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = readConfig(options.env ?? process.env);
  const ipCountKey = ipKey(ip);
  const [rawIpCount, rawIpTtl, rawGlobalCount, rawGlobalTtl] = await pipeline(
    [
      ["GET", ipCountKey],
      ["PTTL", ipCountKey],
      ["GET", GLOBAL_KEY],
      ["PTTL", GLOBAL_KEY],
    ],
    fetchImpl,
    config,
  );
  const ipCount = numberOrZero(rawIpCount);
  const globalCount = numberOrZero(rawGlobalCount);
  if (ipCount >= LOGIN_IP_LIMIT || globalCount >= LOGIN_GLOBAL_LIMIT) {
    const ttlMs = Math.max(numberOrZero(rawIpTtl), numberOrZero(rawGlobalTtl));
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)) };
  }
  await pipeline(
    [
      ["INCR", ipCountKey],
      ["PEXPIRE", ipCountKey, LOGIN_WINDOW_MS],
      ["INCR", GLOBAL_KEY],
      ["PEXPIRE", GLOBAL_KEY, LOGIN_WINDOW_MS],
    ],
    fetchImpl,
    config,
  );
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function releaseLoginAttempt(
  ip: string,
  options: { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = readConfig(options.env ?? process.env);
  await pipeline(
    [
      ["DECR", ipKey(ip)],
      ["DECR", GLOBAL_KEY],
    ],
    fetchImpl,
    config,
  );
}
```

Create `inspirations-farm-app/tests/support/mock-upstash-server.mjs`:

```js
import http from "node:http";

const port = Number(process.argv[2] ?? 3101);
let store = new Map();
let fail = false;

function currentEntry(key) {
  const entry = store.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  return entry;
}

function handleCommand(command) {
  if (!Array.isArray(command) || typeof command[0] !== "string") {
    return { error: "invalid command" };
  }
  const name = command[0].toUpperCase();
  const key = String(command[1]);
  if (name === "GET") {
    const entry = currentEntry(key);
    return { result: entry ? String(entry.value) : null };
  }
  if (name === "PTTL") {
    const entry = currentEntry(key);
    if (!entry) return { result: -2 };
    return entry.expiresAt === null ? { result: -1 } : { result: Math.max(0, entry.expiresAt - Date.now()) };
  }
  if (name === "INCR") {
    const entry = currentEntry(key) ?? { value: 0, expiresAt: null };
    entry.value += 1;
    store.set(key, entry);
    return { result: entry.value };
  }
  if (name === "DECR") {
    const entry = currentEntry(key) ?? { value: 0, expiresAt: null };
    entry.value -= 1;
    store.set(key, entry);
    return { result: entry.value };
  }
  if (name === "PEXPIRE") {
    const entry = currentEntry(key);
    if (!entry) return { result: 0 };
    entry.expiresAt = Date.now() + Number(command[2]);
    store.set(key, entry);
    return { result: 1 };
  }
  return { error: `unsupported command ${name}` };
}

const server = http.createServer(async (request, response) => {
  if (request.url === "/__health" && request.method === "GET") {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("ok");
    return;
  }
  if (request.url === "/__reset" && request.method === "POST") {
    store = new Map();
    fail = false;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.url === "/__fail" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    try {
      fail = JSON.parse(body).fail === true;
    } catch {
      fail = true;
    }
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.url === "/pipeline" && request.method === "POST") {
    if (fail) {
      response.writeHead(503);
      response.end("unavailable");
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const commands = JSON.parse(body);
    if (!Array.isArray(commands)) {
      response.writeHead(400);
      response.end("invalid pipeline");
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(commands.map(handleCommand)));
    return;
  }
  response.writeHead(404);
  response.end("not found");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mock-upstash listening on ${port}`);
});
```

- [ ] **Step 4: Run the unit test to verify it passes**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/login-rate-limit.test.mjs`

Expected: PASS (5 tests). Also verify the mock server starts:

Run: `node inspirations-farm-app/tests/support/mock-upstash-server.mjs 3101` (separate terminal) then `curl -s http://127.0.0.1:3101/__health`
Expected: `ok`.

- [ ] **Step 5: Run the full unit suite and commit**

Run: `npm --prefix inspirations-farm-app test`

Expected: PASS（既有 + Task 1 + Task 2）。

```bash
git add inspirations-farm-app/src/lib/login-rate-limit.ts inspirations-farm-app/tests/login-rate-limit.test.mjs inspirations-farm-app/tests/support/mock-upstash-server.mjs
git commit -m "feat(auth): add fail-closed persistent login rate limiter" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 3: Next.js Auth Integration, Security Headers and Env Docs

**Files:**
- Create: `inspirations-farm-app/src/lib/auth.ts`
- Modify: `inspirations-farm-app/next.config.ts`
- Modify: `inspirations-farm-app/.env.example`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 1 exports; Task 2 not imported here.
- Produces: `requirePageAuth(returnTo)`, `requireApiAuth(req)`, `requireSameOrigin(req)`, `guardApi(req, options?)`, `getClientIp(req)`, `createSessionCookieValue()`, `setSessionCookie(response, token)`, `clearSessionCookie(response)`, `checkPin(pin)` and security headers on all responses.

- [ ] **Step 1: Write the failing route/config test**

Create `inspirations-farm-app/tests/auth-integration.test.mjs`:

```js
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/auth-integration.test.mjs`

Expected: FAIL because `auth.ts`, headers and env vars do not exist.

- [ ] **Step 3: Write the integration code, config and env example**

Create `inspirations-farm-app/src/lib/auth.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_OPTIONS,
  createSessionToken,
  isSameOrigin,
  pinMatches,
  readAuthConfig,
  sanitizeReturnTo,
  verifySessionToken,
  type SessionPayload,
} from "./auth-core";

function verifyToken(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  try {
    return verifySessionToken(token, Math.floor(Date.now() / 1000), readAuthConfig());
  } catch {
    return null;
  }
}

export async function requirePageAuth(returnTo: string): Promise<void> {
  const cookieStore = await cookies();
  if (verifyToken(cookieStore.get(SESSION_COOKIE_NAME)?.value)) return;
  redirect(`/login?returnTo=${encodeURIComponent(sanitizeReturnTo(returnTo))}`);
}

export function requireApiAuth(request: NextRequest): boolean {
  return verifyToken(request.cookies.get(SESSION_COOKIE_NAME)?.value) !== null;
}

function expectedOrigin(request: NextRequest): string {
  const configured = process.env.APP_ORIGIN?.replace(/\/+$/, "");
  if (configured) return configured;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!host) return "";
  const protocol = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
  return `${protocol}://${host}`;
}

export function requireSameOrigin(request: NextRequest): boolean {
  const expected = expectedOrigin(request);
  return expected.length > 0 && isSameOrigin(request.headers.get("origin"), expected);
}

export function guardApi(
  request: NextRequest,
  options: { mutation?: boolean } = {},
): Response | null {
  if (!requireApiAuth(request)) {
    return Response.json(
      { ok: false, error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (options.mutation && !requireSameOrigin(request)) {
    return Response.json(
      { ok: false, error: "Forbidden" },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return null;
}

export function checkPin(pin: unknown): boolean {
  return pinMatches(pin, process.env.APP_PIN);
}

export function createSessionCookieValue(): string {
  return createSessionToken(Math.floor(Date.now() / 1000), readAuthConfig());
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, SESSION_COOKIE_OPTIONS);
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
}

export function getClientIp(request: NextRequest): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}
```

Update `inspirations-farm-app/next.config.ts`:

```ts
import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**.biliimg.com" },
      { protocol: "https", hostname: "**.hdslb.com" },
    ],
  },
  async headers() {
    return [
      {
        source: "/((?!_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest|offline.html).*)",
        headers: [{ key: "Cache-Control", value: "private, no-store" }, ...securityHeaders],
      },
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
```

Append to `inspirations-farm-app/.env.example`:

```dotenv
# Auth session signing required: at least 32 random bytes, e.g. `openssl rand -base64 32`
AUTH_SECRET=
# Increment to invalidate every existing browser session
AUTH_SESSION_VERSION=1
# Public origin used for same-origin mutation checks
APP_ORIGIN=http://localhost:3000
# Persistent login rate-limit store (Upstash Redis REST); unlock fails closed if missing
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
```

- [ ] **Step 4: Run the integration/config/static checks**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/auth-integration.test.mjs`

Expected: PASS (3 tests). Run `npm --prefix inspirations-farm-app run typecheck`; expected: PASS.

- [ ] **Step 5: Commit and push**

```bash
git add inspirations-farm-app/src/lib/auth.ts inspirations-farm-app/next.config.ts inspirations-farm-app/.env.example inspirations-farm-app/tests/auth-integration.test.mjs
git commit -m "feat(auth): add server auth integration and security headers" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 4: Public Login Page, Unlock and Logout API Routes

**Files:**
- Create: `inspirations-farm-app/src/app/api/auth/unlock/route.ts`
- Create: `inspirations-farm-app/src/app/api/auth/logout/route.ts`
- Create: `inspirations-farm-app/src/app/login/page.tsx`
- Create: `inspirations-farm-app/src/app/login/login-form.tsx`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 1 `auth-core`; Task 2 `reserveLoginAttempt`, `releaseLoginAttempt`, `RateLimitUnavailableError`; Task 3 `auth.ts`, `readLimitedBody`.
- Produces: `POST /api/auth/unlock` (`{ pin, returnTo? }` → 200 `{ ok: true, returnTo }` + session cookie; 400/401/403/429/503), `POST /api/auth/logout` (303 `/login` + expired cookie), public `/login` page with placeholder `农场密钥` and button `进入农场`.

- [ ] **Step 1: Write the failing login route/page contract test**

Create `inspirations-farm-app/tests/login-routes.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("unlock route enforces same-origin, limited body and fail-closed rate limiting", () => {
  const unlock = source("../src/app/api/auth/unlock/route.ts");
  assert.match(unlock, /requireSameOrigin\(request\)/);
  assert.match(unlock, /readLimitedBody\(request,\s*512\)/);
  assert.match(unlock, /reserveLoginAttempt/);
  assert.match(unlock, /status:\s*429/);
  assert.match(unlock, /status:\s*503/);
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/login-routes.test.mjs`

Expected: FAIL because the route/page files do not exist.

- [ ] **Step 3: Write the unlock route**

Create `inspirations-farm-app/src/app/api/auth/unlock/route.ts`:

```ts
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import {
  checkPin,
  createSessionCookieValue,
  getClientIp,
  requireSameOrigin,
  setSessionCookie,
} from "@/lib/auth";
import { isValidPinFormat, sanitizeReturnTo } from "@/lib/auth-core";
import { readLimitedBody, RequestBodyTooLargeError } from "@/lib/attachments";
import {
  RateLimitUnavailableError,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from "@/lib/login-rate-limit";

const MAX_UNLOCK_BODY_BYTES = 512;

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", ...headers },
  });
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();
  if (!requireSameOrigin(request)) return json(403, { ok: false, error: "Forbidden" });

  let body: unknown;
  try {
    const bytes = await readLimitedBody(request, MAX_UNLOCK_BODY_BYTES);
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json(error.status, { ok: false, error: "Invalid request" });
    }
    return json(400, { ok: false, error: "Invalid request" });
  }
  if (!body || typeof body !== "object") return json(400, { ok: false, error: "Invalid request" });

  const { pin, returnTo } = body as { pin?: unknown; returnTo?: unknown };
  if (!isValidPinFormat(pin)) return json(400, { ok: false, error: "Invalid PIN format" });

  const ip = getClientIp(request);
  let reservation;
  try {
    reservation = await reserveLoginAttempt(ip);
  } catch (error) {
    const category = error instanceof RateLimitUnavailableError ? "rate_limit_unavailable" : "rate_limit_error";
    console.error("[auth] unlock unavailable", { requestId, category });
    return json(503, { ok: false, error: "Login temporarily unavailable" }, { "Retry-After": "15" });
  }
  if (!reservation.allowed) {
    console.warn("[auth] unlock denied", {
      requestId,
      category: "rate_limited",
      retryAfterSeconds: reservation.retryAfterSeconds,
    });
    return json(
      429,
      { ok: false, error: "Too many attempts" },
      { "Retry-After": String(reservation.retryAfterSeconds) },
    );
  }

  if (!checkPin(pin)) {
    console.warn("[auth] unlock rejected", { requestId, category: "invalid_pin" });
    return json(401, { ok: false, error: "Invalid PIN" });
  }

  try {
    await releaseLoginAttempt(ip);
  } catch (error) {
    console.error("[auth] unlock counter release failed", { requestId, category: "counter_release_failed" });
  }

  let token: string;
  try {
    token = createSessionCookieValue();
  } catch (error) {
    console.error("[auth] unlock config unavailable", { requestId, category: "config_error" });
    return json(503, { ok: false, error: "Login temporarily unavailable" });
  }

  const response = json(200, { ok: true, returnTo: sanitizeReturnTo(returnTo) });
  setSessionCookie(response, token);
  console.info("[auth] unlock ok", { requestId, category: "success" });
  return response;
}
```

- [ ] **Step 4: Write the logout route**

Create `inspirations-farm-app/src/app/api/auth/logout/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";

import { clearSessionCookie, requireSameOrigin } from "@/lib/auth";

export async function POST(request: NextRequest) {
  if (!requireSameOrigin(request)) {
    return NextResponse.json(
      { ok: false, error: "Forbidden" },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: "/login", "Cache-Control": "private, no-store" },
  });
  clearSessionCookie(response);
  return response;
}
```

- [ ] **Step 5: Write the public login page and client form**

Create `inspirations-farm-app/src/app/login/page.tsx`:

```tsx
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { SESSION_COOKIE_NAME, readAuthConfig, sanitizeReturnTo, verifySessionToken } from "@/lib/auth-core";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface LoginPageProps {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const requested = typeof params.returnTo === "string" ? params.returnTo : "/";
  const returnTo = sanitizeReturnTo(requested);
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  let hasValidSession = false;
  if (token) {
    try {
      hasValidSession = verifySessionToken(token, Math.floor(Date.now() / 1000), readAuthConfig()) !== null;
    } catch {
      hasValidSession = false;
    }
  }
  if (hasValidSession) redirect(returnTo);
  return (
    <main className="farm-lock flex min-h-screen items-center justify-center p-4">
      <section className="w-full max-w-sm rounded-[2rem_2rem_0.75rem_2rem] border border-[var(--farm-line)] bg-[var(--farm-paper)]/95 p-8 text-center shadow-[0_30px_80px_rgb(38_56_46_/_18%)] sm:p-10">
        <p className="farm-kicker">PRIVATE GARDEN</p>
        <h1 className="farm-display mt-2 text-3xl font-semibold text-[var(--farm-ink)]">欢迎回到农场</h1>
        <p className="mt-2 text-sm text-[var(--farm-muted)]">输入密钥，继续照看你的灵感。</p>
        <LoginForm returnTo={returnTo} />
      </section>
    </main>
  );
}
```

Create `inspirations-farm-app/src/app/login/login-form.tsx`:

```tsx
"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function LoginForm({ returnTo }: { returnTo: string }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checking || !pin.trim()) return;
    setChecking(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/unlock", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pin.trim(), returnTo }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; returnTo?: string } | null;
      if (response.ok && payload?.ok) {
        window.location.assign(typeof payload.returnTo === "string" ? payload.returnTo : returnTo);
        return;
      }
      if (response.status === 429) setError("尝试次数过多，请稍后再试");
      else if (response.status === 503) setError("登录服务暂不可用，请稍后再试");
      else setError("密钥错误");
      setPin("");
    } catch {
      setError("网络错误，请稍后再试");
    } finally {
      setChecking(false);
    }
  }

  return (
    <form className="mt-7 space-y-3" onSubmit={handleSubmit}>
      <Input
        type="password"
        placeholder="农场密钥"
        value={pin}
        onChange={(event) => {
          setPin(event.target.value);
          setError(null);
        }}
        disabled={checking}
        autoFocus
        autoComplete="current-password"
        inputMode="numeric"
        maxLength={6}
        className="farm-input h-12 rounded-xl text-center text-base tracking-[0.3em]"
      />
      {error && (
        <p className="farm-alert-error animate-in fade-in px-3 py-2 text-sm" role="alert">
          {error}
        </p>
      )}
      <Button
        type="submit"
        disabled={checking || !pin.trim()}
        className="farm-primary-button h-12 w-full"
      >
        {checking ? "验证中..." : "进入农场"}
      </Button>
    </form>
  );
}
```

- [ ] **Step 6: Run the route/page contract test and static checks**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/login-routes.test.mjs`

Expected: PASS (3 tests). Run `npm --prefix inspirations-farm-app run typecheck`; expected: PASS.

- [ ] **Step 7: Commit and push**

```bash
git add inspirations-farm-app/src/app/api/auth/unlock/route.ts inspirations-farm-app/src/app/api/auth/logout/route.ts inspirations-farm-app/src/app/login/page.tsx inspirations-farm-app/src/app/login/login-form.tsx inspirations-farm-app/tests/login-routes.test.mjs
git commit -m "feat(auth): add public login, unlock and logout routes" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 5: Protect Workspace Pages and Make GET Read-Only

**Files:**
- Modify: `inspirations-farm-app/src/app/(workspace)/page.tsx`
- Modify: `inspirations-farm-app/src/app/(workspace)/inspirations/page.tsx`
- Modify: `inspirations-farm-app/src/app/(workspace)/jottings/page.tsx`
- Modify: `inspirations-farm-app/src/lib/dashboard-loader.ts`
- Modify: `inspirations-farm-app/src/lib/data.ts`
- Create: `inspirations-farm-app/tests/read-only-pages.test.mjs`

**Interfaces:**
- Consumes: Task 3 `requirePageAuth(returnTo)`.
- Produces: 未登录 `/`, `/inspirations`, `/jottings` 重定向 `/login?returnTo=...`；`loadTodayWorkspace()` 只读 `getTodos()`，不调用 `getInspirations()` / `syncCompletedIdeas()`；`data.ts` 不再导出 GET 对账入口。

- [ ] **Step 1: Write the failing page/loader contract test**

Create `inspirations-farm-app/tests/read-only-pages.test.mjs`:

```js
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
  assert.match(loader, /getTodos\(\)/);
});

test("data layer no longer exposes GET reconciliation helper", () => {
  const data = read("../src/lib/data.ts");
  assert.ok(!data.includes("syncCompletedIdeas"));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/read-only-pages.test.mjs`

Expected: FAIL because pages do not call `requirePageAuth` and loader still reconciles.

- [ ] **Step 3: Update the workspace pages**

Replace `inspirations-farm-app/src/app/(workspace)/page.tsx`:

```tsx
import { DailyDashboard } from "@/features/daily/daily-dashboard";
import { requirePageAuth } from "@/lib/auth";
import { loadTodayWorkspace } from "@/lib/dashboard-loader";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function TodayPage() {
  await requirePageAuth("/");
  const { daily } = await loadTodayWorkspace();

  return <DailyDashboard initialDaily={daily} />;
}
```

Replace `inspirations-farm-app/src/app/(workspace)/inspirations/page.tsx`:

```tsx
import { InspirationFeed } from "@/features/inspirations/inspiration-feed";
import { requirePageAuth } from "@/lib/auth";
import { getInspirations } from "@/lib/data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function InspirationsPage() {
  await requirePageAuth("/inspirations");
  const items = await getInspirations();

  return <InspirationFeed initialItems={items} />;
}
```

Replace `inspirations-farm-app/src/app/(workspace)/jottings/page.tsx`:

```tsx
import { JottingsCard } from "@/features/jottings/jottings-card";
import { requirePageAuth } from "@/lib/auth";
import { loadJottingsWorkspace } from "@/lib/dashboard-loader";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function JottingsPage() {
  await requirePageAuth("/jottings");
  const { notes } = await loadJottingsWorkspace();

  return <JottingsCard initialNotes={notes} />;
}
```

- [ ] **Step 4: Make the loaders read-only**

Replace `inspirations-farm-app/src/lib/dashboard-loader.ts`:

```ts
import { getTodos } from "@/lib/data";
import type { DailyTask } from "@/lib/github";

export type DailyWorkspaceData =
  | {
      exists: true;
      path?: string;
      sha?: string;
      content?: string;
      tasks?: DailyTask[];
    }
  | { exists: false };

export async function loadTodayWorkspace(): Promise<{ daily: DailyWorkspaceData }> {
  const todos = await getTodos();
  const daily = todos.exists
    ? {
        exists: true as const,
        path: todos.path,
        sha: todos.sha,
        content: todos.content,
        tasks: todos.tasks,
      }
    : { exists: false as const };
  return { daily };
}

export async function loadJottingsWorkspace() {
  const todos = await getTodos();
  return {
    notes: {
      notes: todos.notes ?? [],
      dailyExists: todos.exists,
    },
  };
}
```

Replace `inspirations-farm-app/src/lib/data.ts`:

```ts
/**
 * Server-side read-only data layer.
 * All workspace loaders call these read helpers only after requirePageAuth().
 */

import { getDailyJournal, listInspirationsWithContent } from "@/lib/github";
import { getLogicalBeijingDateString } from "@/lib/beijing-time";

export async function getTodos() {
  const date = getLogicalBeijingDateString();
  return getDailyJournal(date);
}

export async function getInspirations() {
  return listInspirationsWithContent();
}
```

- [ ] **Step 5: Run the contract test and full unit suite**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/read-only-pages.test.mjs`

Expected: PASS (3 tests). Run `npm --prefix inspirations-farm-app test`; expected: PASS.

- [ ] **Step 6: Commit and push**

```bash
git add "inspirations-farm-app/src/app/(workspace)/page.tsx" "inspirations-farm-app/src/app/(workspace)/inspirations/page.tsx" "inspirations-farm-app/src/app/(workspace)/jottings/page.tsx" inspirations-farm-app/src/lib/dashboard-loader.ts inspirations-farm-app/src/lib/data.ts inspirations-farm-app/tests/read-only-pages.test.mjs
git commit -m "feat(auth): require session for workspace pages and pause GET reconciliation" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 6: Guard Existing API Routes and Lock Down Response Caching

**Files:**
- Modify: `inspirations-farm-app/src/app/api/daily/route.ts`
- Modify: `inspirations-farm-app/src/app/api/github/route.ts`
- Modify: `inspirations-farm-app/src/app/api/attachment/route.ts`
- Create: `inspirations-farm-app/tests/api-auth-contract.test.mjs`

**Interfaces:**
- Consumes: Task 3 `guardApi(request, { mutation })`.
- Produces: 所有现有 API 在 handler 开头调用 `guardApi`；GET 使用非 mutation，POST/PUT/PATCH/DELETE 使用 `{ mutation: true }`；attachment GET 响应 `Cache-Control: private, no-store`；未登录返回 401，跨源 mutation 返回 403。

- [ ] **Step 1: Write the failing API contract test**

Create `inspirations-farm-app/tests/api-auth-contract.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

for (const route of [
  ["../src/app/api/daily/route.ts", ["GET", "POST", "PUT", "PATCH", "DELETE"]],
  ["../src/app/api/github/route.ts", ["GET", "POST", "PUT", "PATCH", "DELETE"]],
  ["../src/app/api/attachment/route.ts", ["GET", "POST"]],
]) {
  const [file, methods] = route;
  test(`${file} guards every handler before body or GitHub access`, () => {
    const source = read(file);
    assert.ok(!source.includes("validatePin"));
    for (const method of methods) {
      const start = source.indexOf(`export async function ${method}`);
      assert.ok(start >= 0, `missing ${method}`);
      const nextExport = source.indexOf("\nexport async function ", start + 1);
      const body = source.slice(start, nextExport === -1 ? undefined : nextExport);
      const guardIndex = body.indexOf("guardApi(");
      assert.ok(guardIndex >= 0, `${method} missing guardApi`);
      if (method !== "GET") assert.match(body, /guardApi\(request,\s*\{\s*mutation:\s*true\s*\}\)/);
    }
  });
}

test("attachment GET is private, no-store", () => {
  const source = read("../src/app/api/attachment/route.ts");
  assert.ok(source.includes('"private, no-store"'));
  assert.ok(!source.includes("max-age=86400"));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/api-auth-contract.test.mjs`

Expected: FAIL because routes still use `validatePin`.

- [ ] **Step 3: Update `api/daily/route.ts`**

In `inspirations-farm-app/src/app/api/daily/route.ts`:
- Replace `import { validatePin } from "@/lib/auth";` with `import { guardApi } from "@/lib/auth";`.
- Remove `function deny()`.
- At the start of each exported handler replace `if (!validatePin(req)) return deny();`:
  - `GET`: `const denied = guardApi(request); if (denied) return denied;`
  - `POST`, `PUT`, `PATCH`, `DELETE`: `const denied = guardApi(request, { mutation: true }); if (denied) return denied;`
- Rename each handler parameter to `request` (or keep `req` and call `guardApi(req, ...)` — test expects `guardApi(request`; use `request` consistently).
- Keep existing business logic unchanged.

- [ ] **Step 4: Update `api/github/route.ts`**

In `inspirations-farm-app/src/app/api/github/route.ts`:
- Replace `import { validatePin } from "@/lib/auth";` with `import { guardApi } from "@/lib/auth";`.
- Remove `deny()`.
- Apply the same `guardApi(request)` for `GET` and `guardApi(request, { mutation: true })` at top of `POST`, `PUT`, `PATCH`, `DELETE` before `req.json()` or any GitHub call.

- [ ] **Step 5: Update `api/attachment/route.ts`**

In `inspirations-farm-app/src/app/api/attachment/route.ts`:
- Replace `import { validatePin } from "@/lib/auth";` with `import { guardApi } from "@/lib/auth";`.
- Remove `deny()`.
- At top of `POST` before `readLimitedBody`: `const denied = guardApi(request, { mutation: true }); if (denied) return denied;`.
- At top of `GET` before reading query param:
  ```ts
  const denied = guardApi(request);
  if (denied) return denied;
  ```
- Change the GET response header from `"Cache-Control": "private, max-age=86400"` to `"Cache-Control": "private, no-store"`.
- Update the stale comment that mentions `x-app-pin`.

- [ ] **Step 6: Run the contract test, typecheck and unit suite**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/api-auth-contract.test.mjs`

Expected: PASS (4 tests). Run `npm --prefix inspirations-farm-app test` and `npm --prefix inspirations-farm-app run typecheck`; expected: PASS.

- [ ] **Step 7: Commit and push**

```bash
git add inspirations-farm-app/src/app/api/daily/route.ts inspirations-farm-app/src/app/api/github/route.ts inspirations-farm-app/src/app/api/attachment/route.ts inspirations-farm-app/tests/api-auth-contract.test.mjs
git commit -m "feat(auth): guard existing APIs and disable private response caching" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 7: Client Auth Migration and Shell Cleanup

**Files:**
- Create: `inspirations-farm-app/src/lib/attachment-cache.ts`
- Modify: `inspirations-farm-app/src/lib/api.ts`
- Modify: `inspirations-farm-app/src/components/proxied-image.tsx`
- Modify: `inspirations-farm-app/src/components/app-shell/workspace-shell.tsx`
- Delete: `inspirations-farm-app/src/components/app-shell/lock-screen.tsx`
- Modify: `inspirations-farm-app/src/app/layout.tsx`
- Create: `inspirations-farm-app/tests/client-auth-contract.test.mjs`

**Interfaces:**
- Consumes: Task 4 `/login`; Task 6 protected APIs.
- Produces: `apiFetch` 不再发送 `x-app-pin`；401 时清理附件 object URL 并完整跳转 `/login?returnTo=...`；WorkspaceShell 不再渲染锁屏并显示退出按钮；旧 `app_pin` localStorage 被清理。

- [ ] **Step 1: Write the failing client contract test**

Create `inspirations-farm-app/tests/client-auth-contract.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("client API sends cookie auth and performs full navigation on 401", () => {
  const api = read("../src/lib/api.ts");
  assert.ok(!api.includes("x-app-pin"));
  assert.ok(!api.includes("app_pin"));
  assert.ok(!api.includes("auth:expired"));
  assert.match(api, /credentials:\s*"same-origin"/);
  assert.match(api, /window\.location\.assign/);
  assert.match(api, /clearAttachmentObjectUrls/);
});

test("workspace shell no longer renders the legacy lock screen", () => {
  const shell = read("../src/components/app-shell/workspace-shell.tsx");
  assert.ok(!shell.includes("LockScreen"));
  assert.ok(!shell.includes("hasPin"));
  assert.ok(!shell.includes("useState"));
  assert.match(shell, /\/api\/auth\/logout/);
  assert.match(shell, /退出/);
});

test("attachments cache clears object URLs on auth loss and legacy PIN is removed", () => {
  const cache = read("../src/lib/attachment-cache.ts");
  assert.match(cache, /revokeObjectURL/);
  assert.match(cache, /clearAttachmentObjectUrls/);
  const image = read("../src/components/proxied-image.tsx");
  assert.ok(!image.includes("new Map"));
  const layout = read("../src/app/layout.tsx");
  assert.match(layout, /removeItem\("app_pin"\)/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/client-auth-contract.test.mjs`

Expected: FAIL because legacy PIN/lock-screen code still exists.

- [ ] **Step 3: Add attachment cache cleanup and update client API**

Create `inspirations-farm-app/src/lib/attachment-cache.ts`:

```ts
const CACHE_LIMIT = 40;
const objectUrlCache = new Map<string, string>();

export function getCachedObjectUrl(url: string): string | null {
  const hit = objectUrlCache.get(url) ?? null;
  if (hit) {
    objectUrlCache.delete(url);
    objectUrlCache.set(url, hit);
  }
  return hit;
}

export function cacheObjectUrl(url: string, objectUrl: string): void {
  const previous = objectUrlCache.get(url);
  if (previous && previous !== objectUrl) URL.revokeObjectURL(previous);
  objectUrlCache.set(url, objectUrl);
  while (objectUrlCache.size > CACHE_LIMIT) {
    const oldest = objectUrlCache.keys().next().value;
    if (oldest === undefined) break;
    const stale = objectUrlCache.get(oldest);
    objectUrlCache.delete(oldest);
    if (stale) URL.revokeObjectURL(stale);
  }
}

export function clearAttachmentObjectUrls(): void {
  for (const url of objectUrlCache.values()) URL.revokeObjectURL(url);
  objectUrlCache.clear();
}
```

Replace `inspirations-farm-app/src/lib/api.ts`:

```ts
/**
 * Client-side fetch wrapper.
 * Uses the HttpOnly session cookie; on 401 clears page memory and performs
 * a full navigation to the public login page.
 */

import { clearAttachmentObjectUrls } from "./attachment-cache";
import { captureError } from "./sentry";

export class AuthError extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "AuthError";
  }
}

let redirectingToLogin = false;

function redirectToLogin(): void {
  if (typeof window === "undefined" || redirectingToLogin) return;
  if (window.location.pathname.startsWith("/login")) return;
  redirectingToLogin = true;
  const returnTo = `${window.location.pathname}${window.location.search}`;
  window.location.assign(`/login?returnTo=${encodeURIComponent(returnTo)}`);
}

interface ApiFetchOptions extends RequestInit {
  retryOnNetworkError?: boolean;
}

export async function apiFetch(url: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { retryOnNetworkError = true, ...requestOptions } = options;
  const maxRetries = retryOnNetworkError ? 2 : 0;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        ...requestOptions,
        credentials: "same-origin",
        headers: {
          ...(requestOptions.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
          ...requestOptions.headers,
        },
      });
      if (res.status === 401) {
        clearAttachmentObjectUrls();
        redirectToLogin();
        throw new AuthError();
      }
      return res;
    } catch (err) {
      if (err instanceof AuthError) throw err;
      lastError = err instanceof Error ? err : new Error("Network error");
      captureError(lastError, { url, attempt, maxRetries });
      if (attempt === maxRetries) break;
      await new Promise((resolve) => setTimeout(resolve, 200 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}
```

- [ ] **Step 4: Update ProxiedImage to use the shared cache**

In `inspirations-farm-app/src/components/proxied-image.tsx`:
- Remove module-level `objectUrlCache`, `CACHE_LIMIT`, `getCachedObjectUrl`, and eviction code.
- Import `cacheObjectUrl, getCachedObjectUrl` from `@/lib/attachment-cache`.
- In `loadObjectUrl`: after creating blob URL call `cacheObjectUrl(url, objectUrl)`.
- Update the doc comment and catch comment (401 no longer uses a lock screen; full navigation redirects to `/login`).

- [ ] **Step 5: Simplify WorkspaceShell and remove LockScreen**

Replace `inspirations-farm-app/src/components/app-shell/workspace-shell.tsx`:

```tsx
import { CalendarDays, Sprout } from "lucide-react";

import { CaptureFab } from "@/components/app-shell/capture-fab";
import { ThemeToggle } from "@/components/app-shell/theme-toggle";
import { ToastContainer } from "@/components/app-shell/toast";
import { getLogicalBeijingDateString } from "@/lib/beijing-time";
import { AppNav } from "./app-nav";

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const today = getLogicalBeijingDateString();
  const formattedDate = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
    timeZone: "Asia/Shanghai",
  }).format(new Date(`${today}T12:00:00+08:00`));

  return (
    <div className="farm-app min-h-screen font-sans antialiased">
      <header className="farm-header sticky top-0 z-20">
        <div className="mx-auto flex min-h-[68px] max-w-[1280px] items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <div className="farm-brand-mark" aria-hidden="true">
              <Sprout className="size-5" strokeWidth={1.8} />
            </div>
            <div className="min-w-0">
              <p className="farm-kicker hidden sm:block">PERSONAL IDEA GARDEN</p>
              <h1 className="farm-display truncate text-xl font-semibold leading-none text-[var(--farm-ink)] sm:text-2xl">
                灵感农场
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <div className="farm-date-chip">
              <CalendarDays className="size-4 text-[var(--farm-green)]" strokeWidth={1.8} />
              <div className="farm-date-copy text-right leading-tight">
                <span className="block text-xs font-medium text-[var(--farm-ink)] sm:text-sm">
                  {formattedDate}
                </span>
                <span className="hidden font-mono text-[10px] tracking-wider text-[var(--farm-muted)] sm:block">
                  {today}
                </span>
              </div>
            </div>
            <ThemeToggle />
            <form action="/api/auth/logout" method="post">
              <button
                type="submit"
                className="rounded-xl border border-[var(--farm-line)] px-3 py-2 text-xs font-medium text-[var(--farm-muted)] hover:bg-[var(--farm-paper-deep)] hover:text-[var(--farm-ink)]"
              >
                退出
              </button>
            </form>
          </div>
        </div>
      </header>

      <AppNav variant="desktop" />

      <main className="mx-auto w-full max-w-3xl px-4 pb-[calc(9rem+env(safe-area-inset-bottom))] pt-5 sm:px-6 lg:max-w-[960px] lg:pb-20 lg:pt-7 lg:px-8">
        {children}
      </main>

      <CaptureFab />
      <ToastContainer />
      <AppNav variant="mobile" />
    </div>
  );
}
```

Delete `inspirations-farm-app/src/components/app-shell/lock-screen.tsx`:

```bash
git rm inspirations-farm-app/src/components/app-shell/lock-screen.tsx
```

- [ ] **Step 6: Clear legacy localStorage PIN in root layout script**

In `inspirations-farm-app/src/app/layout.tsx`, inside the existing inline theme script after the `theme-color` line, add:

```js
try{localStorage.removeItem("app_pin")}catch(e){}
```

So the script still wraps the reset in the existing `try { ... } catch(e) {}`.

- [ ] **Step 7: Run contract test, typecheck, lint and unit suite**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/client-auth-contract.test.mjs`

Expected: PASS (3 tests). Run `npm --prefix inspirations-farm-app test`, `npm --prefix inspirations-farm-app run typecheck`, `npm --prefix inspirations-farm-app run lint`; expected: PASS.

- [ ] **Step 8: Commit and push**

```bash
git add inspirations-farm-app/src/lib/attachment-cache.ts inspirations-farm-app/src/lib/api.ts inspirations-farm-app/src/components/proxied-image.tsx inspirations-farm-app/src/components/app-shell/workspace-shell.tsx inspirations-farm-app/src/app/layout.tsx inspirations-farm-app/tests/client-auth-contract.test.mjs
git commit -m "feat(auth): migrate client to session cookie and remove lock overlay" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 8: Static-Only Service Worker and Public Offline Page

**Files:**
- Modify: `inspirations-farm-app/public/sw.js`
- Create: `inspirations-farm-app/public/offline.html`
- Create: `inspirations-farm-app/tests/sw-cache-contract.test.mjs`

**Interfaces:**
- Consumes: none; production layout registration remains `/sw.js`.
- Produces: cache name `inspirations-farm-static-v4`; precache only `offline.html`, `manifest.webmanifest`, `icon.svg`; never cache `/` HTML, RSC, `/api/`, attachments; offline navigation returns public offline page.

- [ ] **Step 1: Write the failing SW contract test**

Create `inspirations-farm-app/tests/sw-cache-contract.test.mjs`:

```js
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/sw-cache-contract.test.mjs`

Expected: FAIL because `sw.js` still precaches `/` and `offline.html` does not exist.

- [ ] **Step 3: Rewrite the service worker**

Replace `inspirations-farm-app/public/sw.js`:

```js
const CACHE_NAME = "inspirations-farm-static-v4";
const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [OFFLINE_URL, "/manifest.webmanifest", "/icon.svg"];
const STATIC_ALLOWLIST = new Set(PRECACHE_URLS);

function isAllowedStatic(pathname) {
  return pathname.startsWith("/_next/static/") || STATIC_ALLOWLIST.has(pathname);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const offline = await caches.match(OFFLINE_URL);
        return offline || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }),
    );
    return;
  }

  if (!isAllowedStatic(url.pathname)) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      });
    }),
  );
});
```

Create `inspirations-farm-app/public/offline.html`:

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>离线 · 灵感农场</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f3f0e6; color: #26382e; font-family: system-ui, sans-serif; }
      main { max-width: 22rem; padding: 2rem; text-align: center; }
      h1 { font-size: 1.5rem; margin: 0 0 0.75rem; }
      p { line-height: 1.6; color: #5d6f63; }
      a { color: #356b4c; }
    </style>
  </head>
  <body>
    <main>
      <h1>当前离线</h1>
      <p>这里只显示公共离线说明页。连接网络后请重新打开应用并登录，以访问你的私人记录。</p>
      <p><a href="/login">前往登录</a></p>
    </main>
  </body>
</html>
```

- [ ] **Step 4: Run the contract test and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/sw-cache-contract.test.mjs`

Expected: PASS (2 tests).

```bash
git add inspirations-farm-app/public/sw.js inspirations-farm-app/public/offline.html inspirations-farm-app/tests/sw-cache-contract.test.mjs
git commit -m "feat(pwa): restrict service worker cache to static allowlist" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 9: Playwright Auth and Service Worker E2E Coverage

**Files:**
- Modify: `inspirations-farm-app/playwright.config.ts`
- Modify: `inspirations-farm-app/tests/e2e/render-regression.spec.ts`
- Create: `inspirations-farm-app/tests/e2e/auth.spec.ts`
- Create: `inspirations-farm-app/tests/e2e/sw-cache.spec.ts`

**Interfaces:**
- Consumes: Task 2 mock Upstash server; Task 4 login page/routes; Task 6 API guards; Task 8 SW/offline page.
- Produces: `npm run test:e2e` 覆盖 V01/V02：未登录无私人数据、登录/登出/过期 Cookie、Cookie 属性、限流 429/503、同源 403、安全头、SW 清理旧缓存与离线公共页。

- [ ] **Step 1: Update Playwright config for mock Upstash and auth env**

Replace the entire `inspirations-farm-app/playwright.config.ts` with:

```ts
import { defineConfig } from "@playwright/test";

const required = ["TEST_GITHUB_PAT", "TEST_REPO_OWNER", "TEST_REPO_NAME"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required test variable: ${name}`);
}
if (process.env.RUN_GITHUB_INTEGRATION !== "1") {
  throw new Error("Refusing E2E without RUN_GITHUB_INTEGRATION=1");
}
if (process.env.TEST_REPO_NAME !== "inspirations-farm-test-vault") {
  throw new Error("Refusing E2E against a non-test repository");
}

const TEST_ORIGIN = "http://localhost:3100";
const TEST_AUTH_SECRET = "test-auth-secret-0123456789abcdef0123456789";

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  reporter: "list",
  use: {
    baseURL: TEST_ORIGIN,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node tests/support/mock-upstash-server.mjs 3101",
      url: "http://localhost:3101/__health",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "npm run dev -- --port 3100",
      url: `${TEST_ORIGIN}/login`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        GITHUB_PAT: process.env.TEST_GITHUB_PAT!,
        REPO_OWNER: process.env.TEST_REPO_OWNER!,
        REPO_NAME: process.env.TEST_REPO_NAME!,
        APP_PIN: "1234",
        APP_ORIGIN: TEST_ORIGIN,
        AUTH_SECRET: TEST_AUTH_SECRET,
        AUTH_SESSION_VERSION: "1",
        UPSTASH_REDIS_REST_URL: "http://localhost:3101",
        UPSTASH_REDIS_REST_TOKEN: "test-upstash-token",
        ATTACHMENTS_DIR: "Assets/Sources",
        DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
        NEXT_PUBLIC_SENTRY_DSN: "",
      },
    },
  ],
});
```

- [ ] **Step 2: Update the existing render regression login flow**

In `inspirations-farm-app/tests/e2e/render-regression.spec.ts`, replace the two lock-screen lines with the `/login` flow:

```ts
  await page.goto("/inspirations");
  await expect(page).toHaveURL(/\/login\?returnTo=%2Finspirations$/);
  await page.getByPlaceholder("农场密钥").fill("1234");
  await page.getByRole("button", { name: "进入农场" }).click();
  await expect(page).toHaveURL(/\/inspirations$/);
  // ... existing assertions remain unchanged ...
```

- [ ] **Step 3: Add auth/security E2E tests**

Create `inspirations-farm-app/tests/e2e/auth.spec.ts`:

```ts
import { test, expect } from "@playwright/test";

const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://localhost:3101";

test.beforeEach(async ({ request }) => {
  await request.post(`${UPSTASH}/__reset`);
});

test("unauthenticated workspace and APIs expose no private data", async ({ page, request }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login\?returnTo=%2F$/);
  await expect(page.getByPlaceholder("农场密钥")).toBeVisible();
  await expect(page.getByText("Render fixture")).toHaveCount(0);

  for (const path of ["/api/daily?date=2026-01-01", "/api/github", "/api/attachment?file=x.png"]) {
    const response = await request.get(path);
    expect(response.status()).toBe(401);
    expect(await response.text()).not.toContain("Render fixture");
    expect(response.headers()["cache-control"]).toContain("private, no-store");
  }

  const pageResponse = await request.get("/", { maxRedirects: 0 });
  expect(pageResponse.status()).toBe(307);
  expect(pageResponse.headers()["location"]).toContain("/login?returnTo=%2F");
  expect(pageResponse.headers()["cache-control"]).toContain("private, no-store");
  expect(pageResponse.headers()["x-content-type-options"]).toBe("nosniff");
  expect(pageResponse.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(pageResponse.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");

  const rscResponse = await request.get("/", { headers: { RSC: "1" }, maxRedirects: 0 });
  expect([307, 303]).toContain(rscResponse.status());
  expect(await rscResponse.text()).not.toContain("Render fixture");
});

test("unlock sets cookie attributes and logout clears the session", async ({ request, page }) => {
  const unlock = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234", returnTo: "/inspirations?tab=open" },
  });
  expect(unlock.status()).toBe(200);
  const setCookie = unlock.headers()["set-cookie"] ?? "";
  expect(setCookie).toContain("farm_session=");
  expect(setCookie).toContain("HttpOnly");
  expect(setCookie).toContain("Secure");
  expect(setCookie).toContain("SameSite=Lax");
  expect(setCookie).toContain("Path=/");
  expect(setCookie).toContain("Max-Age=604800");

  const authorized = await request.get("/api/daily?date=2026-01-01");
  expect(authorized.status()).toBe(200);

  const logout = await request.post("/api/auth/logout", {
    headers: { Origin: ORIGIN },
    maxRedirects: 0,
  });
  expect(logout.status()).toBe(303);
  expect(logout.headers()["location"]).toBe("/login");
  const afterLogout = await request.get("/api/daily?date=2026-01-01");
  expect(afterLogout.status()).toBe(401);

  // Browser login/logout uses full page navigation.
  await page.goto("/login?returnTo=/inspirations");
  await page.getByPlaceholder("农场密钥").fill("1234");
  await page.getByRole("button", { name: "进入农场" }).click();
  await expect(page).toHaveURL(`${ORIGIN}/inspirations`);
  await page.getByRole("button", { name: "退出" }).click();
  await expect(page).toHaveURL(`${ORIGIN}/login`);
  await page.goto("/inspirations");
  await expect(page).toHaveURL(/\/login\?returnTo=%2Finspirations$/);
});

test("same-origin checks reject cross-site unlock and mutations", async ({ request }) => {
  const forged = await request.get("/api/daily?date=2026-01-01", {
    headers: { Cookie: "farm_session=forged.token" },
  });
  expect(forged.status()).toBe(401);

  const crossUnlock = await request.post("/api/auth/unlock", {
    headers: { Origin: "http://evil.example" },
    data: { pin: "1234" },
  });
  expect(crossUnlock.status()).toBe(403);

  const missingOrigin = await request.post("/api/auth/unlock", { data: { pin: "1234" } });
  expect(missingOrigin.status()).toBe(403);

  const unlock = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);

  const crossMutation = await request.post("/api/daily", {
    headers: { Origin: "http://evil.example" },
    data: { date: "2026-01-01" },
  });
  expect(crossMutation.status()).toBe(403);
});

test("login rate limiter enforces 5 IP failures, 10 global failures and fail-closed 503", async ({ request }) => {
  for (let index = 0; index < 5; index += 1) {
    const response = await request.post("/api/auth/unlock", {
      headers: { Origin: ORIGIN, "X-Forwarded-For": "203.0.113.10" },
      data: { pin: "9999" },
    });
    expect(response.status()).toBe(401);
  }
  const blockedIp = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN, "X-Forwarded-For": "203.0.113.10" },
    data: { pin: "1234" },
  });
  expect(blockedIp.status()).toBe(429);
  expect(Number(blockedIp.headers()["retry-after"])).toBeGreaterThan(0);

  await request.post(`${UPSTASH}/__reset`);
  for (let index = 0; index < 10; index += 1) {
    const response = await request.post("/api/auth/unlock", {
      headers: { Origin: ORIGIN, "X-Forwarded-For": `198.51.100.${index + 1}` },
      data: { pin: "9999" },
    });
    expect(response.status()).toBe(401);
  }
  const blockedGlobal = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN, "X-Forwarded-For": "198.51.100.200" },
    data: { pin: "1234" },
  });
  expect(blockedGlobal.status()).toBe(429);

  await request.post(`${UPSTASH}/__reset`);
  await request.post(`${UPSTASH}/__fail`, { data: { fail: true } });
  const unavailable = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unavailable.status()).toBe(503);
  await request.post(`${UPSTASH}/__reset`);
});
```

- [ ] **Step 4: Add service worker upgrade/offline E2E test**

Create `inspirations-farm-app/tests/e2e/sw-cache.spec.ts`:

```ts
import { test, expect } from "@playwright/test";

test("service worker removes legacy private caches and offline navigation shows only public page", async ({ page, context }) => {
  await page.goto("/login");
  await page.evaluate(async () => {
    localStorage.setItem("app_pin", "1234");
    const legacy = await caches.open("inspirations-farm-v3");
    await legacy.put("/", new Response("<html>PRIVATE_LEGACY</html>", { headers: { "Content-Type": "text/html" } }));
    await legacy.put("/api/github", new Response("{\"private\":true}", { headers: { "Content-Type": "application/json" } }));
    await legacy.put("/inspirations", new Response("PRIVATE_RSC", { headers: { "Content-Type": "text/x-component" } }));
  });

  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
      });
    }
  });

  const state = await page.evaluate(async () => {
    const names = await caches.keys();
    const paths: string[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
    }
    return { names, paths };
  });
  expect(state.names).toContain("inspirations-farm-static-v4");
  expect(state.names).not.toContain("inspirations-farm-v3");
  expect(state.paths).not.toContain("/");
  expect(state.paths.some((path) => path.startsWith("/api/"))).toBe(false);
  expect(
    state.paths.every((path) =>
      path.startsWith("/_next/static/") ||
      ["/offline.html", "/icon.svg", "/manifest.webmanifest"].includes(path),
    ),
  ).toBe(true);

  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem("app_pin"))).toBeNull();
  await context.setOffline(true);
  await page.goto("/inspirations");
  await expect(page.getByText("当前离线")).toBeVisible();
  expect(await page.content()).not.toContain("Render fixture");
  expect(await page.content()).not.toContain("PRIVATE_LEGACY");
  await context.setOffline(false);
});
```

Note: the `_next/static` assertion above is intentionally not asserted; remove that line if lint complains (`expect(state.paths.some(...)).toBe(false || true)` is not a meaningful assertion). Replace it with a concrete assertion that no cached path is a page or API:

```ts
expect(state.paths.every((path) => path.startsWith("/_next/static/") || path === "/offline.html" || path === "/icon.svg" || path === "/favicon.ico" || path === "/manifest.webmanifest")).toBe(true);
```

- [ ] **Step 5: Run the full E2E suite**

Run (with test env loaded):

```bash
set -a; source .env.test.local; set +a
npm --prefix inspirations-farm-app run test:e2e
```

Expected: PASS（render regression + auth + sw-cache）。If `Secure` cookie is rejected by localhost HTTP, stop and record failure; do not weaken cookie attributes in production—review Playwright localhost HTTPS or test-only secure-origin setup with user.

- [ ] **Step 6: Commit and push**

```bash
git add inspirations-farm-app/playwright.config.ts inspirations-farm-app/tests/e2e/render-regression.spec.ts inspirations-farm-app/tests/e2e/auth.spec.ts inspirations-farm-app/tests/e2e/sw-cache.spec.ts
git commit -m "test(e2e): cover session auth, rate limits and static SW" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 10: S1 Verification Record and Handoff

**Files:**
- Modify: `inspirations-farm-app/progress.txt`
- Modify: `inspirations-farm-app/lessons.md` (only if an executed failure produced a new lesson)
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`
- Create: `docs/plan/inspirations-farm-v2/2026-12-23-s1-verification.md`（执行时按实际日期命名，例如 `2026-12-23-s1-verification.md`）

**Interfaces:**
- Consumes: all Task 1–9 outputs.
- Produces: V01–V02 evidence with exact commands/outputs; phase 1 decision; no S2 implementation.

- [ ] **Step 1: Run the complete Phase 1 quality gate**

From repo root with isolated test env loaded for network commands:

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
set -a; source .env.test.local; set +a
npm --prefix inspirations-farm-app run test:github
npm --prefix inspirations-farm-app run test:e2e
```

Expected: all PASS; `build` route table still has dynamic `ƒ /`, `ƒ /api/*`, `ƒ /inspirations`, `ƒ /jottings`, plus new `ƒ /login` and `ƒ /api/auth/*`; no route becomes static.

- [ ] **Step 2: Record V01 and V02 evidence**

Append a new section to `docs/plan/security-data-integrity-2026-12-07/04-verification.md` including:

```text
## 15. Phase 1 验证记录（执行日期）

- 环境：Node v26.15.1；Next.js 16.5.0；端口 3100 隔离测试 vault；mock Upstash 3101；Chromium 159.0.8154.6
- V01：
  - 未登录页面重定向 /login?returnTo=...，响应无私人标记，API 401：记录实际结果
  - 会话 Cookie HttpOnly/Secure/SameSite=Lax/Path=/：passed/failed
  - 登出 303 /login 并清除 Cookie；过期/伪造 Cookie 401：passed/failed
  - 限流 5 IP / 10 全局 429 + Retry-After；Store 失败 503：passed/failed
  - 同源 mutation 403：passed/failed
  - 响应头 Cache-Control private,no-store / nosniff / Referrer-Policy / frame-ancestors：passed/failed
- V02：
  - GET 只读（dashboard-loader 不再调用 getInspirations/syncCompletedIdeas）：passed/failed
  - SW 旧缓存清除、仅静态缓存、离线只显示 offline.html：passed/failed
- 命令结果：test / typecheck / lint / build / test:github / test:e2e 的实际输出与 pass/fail
- 未运行项与剩余风险：Vercel WAF 真实规则与部署 env 尚未配置（未部署）；完整 CSP 未实现（本阶段仅 frame-ancestors）；S2 写入层未实施。
- 回退：恢复本阶段提交；保留测试仓库与历史证据；不修改用户数据。
```

Create `docs/plan/inspirations-farm-v2/2026-12-23-s1-verification.md`（按实际执行日期命名）with the same passed/failed/not-run table and links to test output files.

- [ ] **Step 3: Update `progress.txt`**

```text
Done
- S0 security foundation baseline
- S1 server sessions, login rate limiting, read-only GET and static-only service worker

Doing
- Phase 1 review only

Next
- Write and review phase-2-implementation-plan.md (unified GraphQL writes and resource boundaries)

Bugs
- All production findings remain open until their owning phase supplies passing evidence
```

- [ ] **Step 4: Commit and push verification records**

```bash
git add inspirations-farm-app/progress.txt inspirations-farm-app/lessons.md docs/plan/security-data-integrity-2026-12-07/04-verification.md docs/plan/inspirations-farm-v2/
git commit -m "docs(verification): record phase 1 auth and cache evidence" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

- [ ] **Step 5: Stop and request S2 plan approval**

Do not start S2 (unified GraphQL writes, path whitelist, YAML validation, operation dedupe) until this Phase 1 evidence is reviewed and approved. Report actual commands, pass/fail/not-run, remaining risks, and the exact next review request.
