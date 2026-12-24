# Phase 4（S4 规模、文档、恢复与最终验收）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) unless the user chooses subagent-driven. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不引入新运行时依赖、不触碰真实 vault/生产配置的前提下，完成 S4 的低风险规模与错误隔离改进、文档/环境/CI 对齐、V17 隔离恢复与降级演练，以及 V08/V17 的最终验证记录，使 S0–S4 基础线具备可复核的完成证据（真实部署/设备项如实标记 not-run）。

**Architecture:** 读取侧新增轻量有界并发/单文件超时/GET 有限重试/结构化只读指标；首页保持只读日记且不扫描全灵感库；灵感列表通过可注入 loader 的纯函数测试隔离单文件失败。文档以真实路由、会话、统一 GraphQL 写入、04:00 逻辑日、外部 Hermes 职责、Sentry 现状、恢复步骤和功能状态为准；CI 仅运行无秘密的本地质量门与 Python rollover 测试，不部署、不创建凭证。V17 用合成 vault 的隔离恢复演练与降级契约测试提供本地证据；真实 Vercel/WAF/Upstash/真机/离线 V12 仍标记 not-run。

**Tech Stack:** Node.js >=22.12.0; Next.js 16.5.0 App Router; React 19.2.4; TypeScript; Node test runner (`--experimental-strip-types`); Playwright 1.65.2; Python 3.12+ unittest (`ops/hermes`); GitHub Actions YAML。

**Spec:** `docs/plan/security-data-integrity-2026-12-07/02-design.md` §14–§17，`03-implementation-plan.md` Phase 4，`docs/plan/inspirations-farm-v2/03-delivery.md` S4，`04-acceptance.md` V08/V17。

## Global Constraints

- 不读不写真实 vault，不修改生产 Hermes 任务、Debian 脚本或 Vercel/Upstash/云配置、域名、PAT、部署。
- 只使用本地合成 fixture 与隔离测试仓库；集成测试仍需 `RUN_GITHUB_INTEGRATION=1` + 精确 `inspirations-farm-test-vault`。
- 不新增运行时 npm 依赖；不运行 `npm audit fix --force`；不改依赖锁版本（除非发现阻断且另行说明）。
- 写入边界继续保持 `POST /api/operations` → `executeOperation` → `createCommitOnBranch`；旧 Contents 写路由不存在。
- 读取指标不得包含文件正文、标题、路径内容、PAT/session/PIN；只记录操作名、文件数、请求数、耗时毫秒、错误类别计数。
- 只对安全 GET 做有限重试；不重试 mutation。
- 所有验证结果如实标记 passed / failed / not-run；不把自动化测试或文档写成真实部署/真机证据。
- 保留既有未跟踪用户文档 `docs/plan/inspirations-farm-v2/09-vault-layout.md`、`10-vault-audit.md` 原样不覆盖；不把 `.env.local` 等 secret 纳入提交或日志。
- 每个任务先写失败测试并实际运行，再最小实现；每任务按用户授权自动 commit + push。

## Review Focus

1. **读取规模与隔离**：灵感列表并发有界（默认 8）、单文件超时/失败产生可见 `parseError` 而不拖垮整页；首页不读取灵感库；GET 仅有限重试，POST/写请求不重试；指标无私人内容。对应测试：Task 1。
2. **文档与配置漂移**：根/应用 README、CLAUDE、`.env.example`、CI 与真实路由/会话/04:00/外部 Hermes/写入 API/Sentry 现状一致，无 `CRON_SECRET`/旧 cron/旧 PIN 遮罩描述。对应测试：Task 2。
3. **V17 恢复与降级**：合成 vault 隔离恢复后笔记、媒体引用、任务 ID、用户状态边界可读；模型/供应商/后台/网络/桌面关机均有明确降级且不自动发消息或写入；外部 Hermes provider 失败 fail-closed。对应测试：Task 3。
4. **最终证据完整性**：S0–S3 回归重跑，V08/V17 逐项记录真实输出与 not-run；保留 rollback/恢复说明；不把 not-run 写成通过。对应测试：Task 4。

---

### Task 1: 有界并发读取、单文件超时、GET 重试与只读指标

**Files:**
- Create: `inspirations-farm-app/src/lib/bounded-map.ts`
- Create: `inspirations-farm-app/src/lib/read-metrics.ts`
- Create: `inspirations-farm-app/tests/read-scaling.test.mjs`
- Modify: `inspirations-farm-app/src/lib/github-client.ts`
- Modify: `inspirations-farm-app/src/lib/github.ts`
- Modify: `inspirations-farm-app/src/lib/dashboard-loader.ts`（仅必要时加读取说明，不放宽首页读取）
- Modify: `inspirations-farm-app/tests/read-only-pages.test.mjs`

**Interfaces:**
- Produces: `mapWithConcurrency<T, R>(items, limit, worker)`；`withReadMetrics(operation, files, fn)` → `{ result, summary }`；`recordGitHubRequest()`、`recordGitHubError(category)`、`classifyReadError(error)`、`logReadSummary(summary)`；`loadInspirationsFromFiles(files, loader, options?)`；`getFileContent`/`getRawFile` 保留原签名。
- Constraints: `DEFAULT_READ_CONCURRENCY = 8`；`DEFAULT_READ_TIMEOUT_MS = 10_000`；`DEFAULT_FILE_TIMEOUT_MS = 8_000`；`GITHUB_READ_MAX_RETRIES = 2`（总尝试最多 3 次，仅 GET/HEAD）；重试等待短且有界。

- [ ] **Step 1: 写有界并发与读取指标失败测试**

Create `tests/read-scaling.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { mapWithConcurrency } from "../src/lib/bounded-map.ts";
import {
  withReadMetrics,
  recordGitHubRequest,
  recordGitHubError,
  classifyReadError,
} from "../src/lib/read-metrics.ts";

test("mapWithConcurrency preserves order and bounds active workers", async () => {
  let active = 0;
  let peak = 0;
  const items = Array.from({ length: 20 }, (_, i) => i);
  const result = await mapWithConcurrency(items, 4, async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return item * 2;
  });
  assert.deepEqual(result, items.map((n) => n * 2));
  assert.equal(peak <= 4, true);
  assert.equal(peak >= 2, true);
});

test("read metrics count requests/errors without private payload", async () => {
  const { summary } = await withReadMetrics("listInspirations", 2, async () => {
    recordGitHubRequest();
    recordGitHubRequest();
    recordGitHubError(classifyReadError(new Error("timed out")));
    return { items: ["PRIVATE NOTE CONTENT"] };
  });
  assert.equal(summary.files, 2);
  assert.equal(summary.requests, 2);
  assert.ok(summary.durationMs >= 0);
  assert.match(summary.errors.timeout, /^1$/);
  assert.ok(!JSON.stringify(summary).includes("PRIVATE NOTE CONTENT"));
});

test("error classification covers timeout, rate limit, not found and server errors", () => {
  const timeout = Object.assign(new Error("timeout"), { name: "TimeoutError" });
  assert.equal(classifyReadError(timeout), "timeout");
  assert.equal(classifyReadError({ status: 404 }), "not_found");
  assert.equal(classifyReadError({ status: 503 }), "http_5xx");
  assert.equal(classifyReadError({ status: 403, name: "GitHubRateLimitError" }), "rate_limit");
  assert.equal(classifyReadError(new Error("parse"))), "unknown");
});
```

Modify `tests/read-only-pages.test.mjs` add:

```js
test("home page does not read inspiration library and loader keeps daily-only path", () => {
  const page = read("../src/app/(workspace)/page.tsx");
  const loader = read("../src/lib/dashboard-loader.ts");
  assert.ok(!page.includes("getInspirations"));
  assert.ok(!loader.includes("getInspirations"));
  assert.match(loader, /loadTodayWorkspace[\s\S]*getTodos/);
});
```

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/read-scaling.test.mjs inspirations-farm-app/tests/read-only-pages.test.mjs`
Expected: FAIL new modules missing.

- [ ] **Step 2: 实现 bounded-map 与 read-metrics**

Create `src/lib/bounded-map.ts`：

```ts
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const concurrency = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 1, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => run()));
  return results;
}
```

Create `src/lib/read-metrics.ts`：

```ts
import { AsyncLocalStorage } from "node:async_hooks";

export type ReadErrorCategory =
  | "timeout" | "rate_limit" | "not_found" | "conflict"
  | "http_5xx" | "http_4xx" | "network" | "unknown";

export interface ReadSummary {
  operation: string;
  files: number;
  requests: number;
  durationMs: number;
  errors: Record<string, number>;
}

interface MetricsContext { requests: number; errors: Record<string, number>; }
const storage = new AsyncLocalStorage<MetricsContext>();

export function classifyReadError(error: unknown): ReadErrorCategory {
  if (!error || typeof error !== "object") return "unknown";
  const candidate = error as { name?: string; status?: number; code?: string };
  if (candidate.name === "TimeoutError" || candidate.name === "AbortError" || candidate.code === "ABORT_ERR" || /timed? ?out/i.test(String((error as Error).message ?? ""))) return "timeout";
  if (candidate.name === "GitHubRateLimitError" || candidate.status === 429) return "rate_limit";
  if (candidate.status === 404) return "not_found";
  if (candidate.status === 409) return "conflict";
  if (typeof candidate.status === "number" && candidate.status >= 500) return "http_5xx";
  if (typeof candidate.status === "number" && candidate.status >= 400) return "http_4xx";
  if (candidate.name === "TypeError" || candidate.name === "FetchError") return "network";
  return "unknown";
}

export function recordGitHubRequest(): void {
  const context = storage.getStore();
  if (context) context.requests += 1;
}

export function recordGitHubError(category: string): void {
  const context = storage.getStore();
  if (context) context.errors[category] = (context.errors[category] ?? 0) + 1;
}

export function formatReadSummary(summary: ReadSummary): string {
  return JSON.stringify({
    operation: summary.operation,
    files: summary.files,
    requests: summary.requests,
    durationMs: summary.durationMs,
    errors: summary.errors,
  });
}

export function logReadSummary(summary: ReadSummary): void {
  console.info("[read-summary]", formatReadSummary(summary));
}

export async function withReadMetrics<T>(
  operation: string,
  files: number,
  fn: () => Promise<T>,
): Promise<{ result: T; summary: ReadSummary }> {
  const context: MetricsContext = { requests: 0, errors: {} };
  const started = Date.now();
  const result = await storage.run(context, fn);
  return {
    result,
    summary: {
      operation,
      files,
      requests: context.requests,
      durationMs: Date.now() - started,
      errors: context.errors,
    },
  };
}
```

- [ ] **Step 3: 实现 GET 超时/有限重试与 github-client 指标**

修改 `github-client.ts`：
- 增加常量 `DEFAULT_READ_TIMEOUT_MS = 10_000`、`MAX_READ_RETRIES = 2`；读取 `process.env.GITHUB_READ_TIMEOUT_MS` 时每次调用解析，非正数回退默认。
- 抽出 `readFetch(url, options, accept, parser)`：
  - `method = (options.method ?? "GET").toUpperCase()`；`canRetry = method === "GET" || method === "HEAD"`；`attempts = canRetry ? MAX_READ_RETRIES + 1 : 1`。
  - 每次尝试 `recordGitHubRequest()`；`signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)`；`fetch(url, {...options, signal, cache:"no-store", headers:{Authorization, Accept: accept, "X-GitHub-Api-Version":"2022-11-28", ...options.headers}})`。
  - `res.ok`：返回 `parser(res)`（JSON 或 arrayBuffer）。
  - 非 ok：读取 body 仅用于分类，不打印 body；403 + `x-ratelimit-remaining:0` → `GitHubRateLimitError`（不重试）；409 → `GitHubConflictError`（不重试）；5xx 或网络/超时在 `attempt < attempts - 1` 时 `await sleep(150 * 2**attempt)` 后重试；最终抛 `GitHubApiError`/原错误，并 `recordGitHubError(classifyReadError(...))`。
  - 不在任何日志包含正文、文件路径或 Authorization；`githubFetchFor`、`githubFetch`、`githubFetchRaw` 复用该 helper（`githubFetchRaw` parser 返回 `res.arrayBuffer()`）。

Add to `github.ts`：

```ts
export interface InspirationLoadOptions {
  concurrency?: number;
  perFileTimeoutMs?: number;
}

export async function loadInspirationsFromFiles(
  files: FileListItem[],
  loadRaw: (path: string) => Promise<string>,
  options: InspirationLoadOptions = {},
): Promise<InspirationItem[]> {
  const concurrency = options.concurrency ?? 8;
  const timeoutMs = options.perFileTimeoutMs ?? 8_000;
  return mapWithConcurrency(files, concurrency, async (file) => {
    try {
      const raw = await withTimeout(loadRaw(file.path), timeoutMs);
      return parseInspirationFile(file, raw);
    } catch (error) {
      const category = classifyReadError(error);
      recordGitHubError(category);
      return {
        name: file.name,
        path: file.path,
        sha: file.sha,
        id: file.name.replace(/\.md$/, ""),
        title: file.name,
        createdAt: file.name.replace(/\.md$/, ""),
        status: "active",
        priority: "p2",
        tags: [],
        content: "",
        parseError: category === "timeout" ? "Read timed out" : `Load failed: ${category}`,
      };
    }
  });
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("Read timed out"), { name: "TimeoutError" })), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}
```

`listInspirationsWithContent`：

```ts
const { result, summary } = await withReadMetrics("listInspirations", files.length, async () => {
  recordGitHubRequest();
  return loadInspirationsFromFiles(files, getFileContent, {
    concurrency: options.concurrency ?? 8,
    perFileTimeoutMs: options.perFileTimeoutMs ?? 8_000,
  });
});
logReadSummary(summary);
return result.filter((item) => options.includeCompleted || item.status !== "completed").sort(...);
```

（`files = await listInspirations()` 也在 metrics 外或内按实际请求计数；实现确保请求计数包含目录列表请求，文件加载按实际请求记录。`getFileContent` 移除每次 fetch 的 `console.log`，不打印路径/正文。）

- [ ] **Step 4: 写并运行真实有界/超时/失败隔离测试**

在 `tests/read-scaling.test.mjs` 追加：

```js
import { loadInspirationsFromFiles } from "../src/lib/github.ts";

test("inspiration loader bounds concurrency, isolates per-file failures and timeouts", async () => {
  const files = Array.from({ length: 10 }, (_, i) => ({ name: `${i}.md`, path: `Inspirations/${i}.md`, sha: "a".repeat(40), size: 10 }));
  let active = 0;
  let peak = 0;
  const items = await loadInspirationsFromFiles(files, async (path) => {
    active += 1;
    peak = Math.max(peak, active);
    const index = Number(path.match(/(\\d+)\\.md$/)[1]);
    await new Promise((r) => setTimeout(r, index === 1 ? 40 : 5));
    active -= 1;
    if (index === 2) throw Object.assign(new Error("Read timed out"), { name: "TimeoutError" });
    if (index === 3) throw new Error("boom");
    return `---\ntype: inspiration\nstatus: active\n---\n# 标题 ${index}\n`;
  }, { concurrency: 3, perFileTimeoutMs: 15 });
  assert.ok(peak <= 3);
  assert.equal(items.length, 10);
  assert.equal(items[2].parseError, "Read timed out");
  assert.match(items[3].parseError, /^Load failed:/);
  assert.equal(items[0].parseError, undefined);
});
```

并在 `tests/github-resilience.test.mjs`（或新建 `tests/github-read-retry.test.mjs`）用 `globalThis.fetch` 假响应验证：
- GET 503 一次后 200 成功，调用次数 2；
- GET 404 不重试，调用次数 1；
- POST（通过 `githubFetchFor` options.method）503 不重试；
- 超时（`GITHUB_READ_TIMEOUT_MS=1` + 延迟 fetch）映射 `TimeoutError` 且不泄露响应正文：
  - 清理 `globalThis.fetch` 与 env 恢复。

- [ ] **Step 5: 运行并提交**

Run: `npm --prefix inspirations-farm-app test`、`typecheck`、`lint`、`build`。Commit: `feat(s4): bound inspiration reads and add read metrics`.

---

### Task 2: 文档、环境样例、功能状态与 CI 对齐

**Files:**
- Modify: `inspirations-farm-app/.env.example`
- Modify: `README.md`、`README.zh-CN.md`、`inspirations-farm-app/README.md`
- Rewrite: `inspirations-farm-app/CLAUDE.md`（≤80 行，准确架构/命令/边界）
- Create: `inspirations-farm-app/tests/docs-contract.test.mjs`
- Create: `.github/workflows/ci.yml`
- Modify: `docs/plan/inspirations-farm-v2/README.md` 顶部状态（仅状态摘要，不改历史计划）

**Interfaces:**
- Produces: 文档中统一记录的当前真实路由（`/`、`/jottings`、`/inspirations`、`/login`；API：`/api/auth/unlock`、`/api/auth/logout`、`/api/daily` GET、`/api/github` GET（含 `?archived=1`）、`/api/attachment` GET、`/api/operations` POST、`/api/operations/[operationId]` GET）、会话认证、04:00 逻辑日、外部 Hermes 07:30 职责、Sentry 仅控制台现状、无应用 cron/旧写路由；恢复与回退规程（V17 相关文档）；CI 无秘密质量门。

- [ ] **Step 1: 写文档契约失败测试**

Create `tests/docs-contract.test.mjs`：

```js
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
  for (const name of ["AUTH_SECRET", "AUTH_SESSION_VERSION", "APP_ORIGIN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "GITHUB_PAT", "REPO_OWNER", "REPO_NAME", "TEST_GITHUB_PAT", "RUN_GITHUB_INTEGRATION"]) {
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
});
```

Run test; Expected: FAIL（旧文档/cron 字符串/无 CI）。

- [ ] **Step 2: 更新文档与环境样例**

`.env.example`：移除 `CRON_SECRET`；保留/注释 `GITHUB_PAT`、`REPO_OWNER`、`REPO_NAME`、`REPO_BRANCH`（可选，默认 main）、`APP_PIN`（仅作为服务端 unlock 校验 PIN，不是客户端存储锁屏）、`AUTH_SECRET`（>=32 bytes，必填）、`AUTH_SESSION_VERSION`、`APP_ORIGIN`、`TRUST_PROXY_IP_HEADERS`、`UPSTASH_REDIS_REST_URL`/`TOKEN`、`ATTACHMENTS_DIR`、`DIARY_TEMPLATE_PATH`、`NEXT_PUBLIC_SENTRY_DSN`（注明当前仅控制台占位、未安装 SDK）、`GITHUB_READ_TIMEOUT_MS`（可选，默认 10000）、`TEST_*` 与 `RUN_GITHUB_INTEGRATION=0`；注释说明逻辑日 04:00（Asia/Shanghai）。

根 `README.md` / `README.zh-CN.md` / 应用 `README.md`：
- 删除旧 `CRON_SECRET`、Vercel Cron/rollover endpoint、`app_pin` 客户端遮罩/旧文件结构/旧 PIN header 描述。
- 写明：session cookie（`farm_session`）认证、`/api/operations` 统一写入与幂等 operationId、GET 只读、04:00 逻辑日与手动切换、外部 Hermes 07:30「每日日记带入」由外部任务负责（本仓库不部署/不修改生产任务；B 方案保留 `^if-<uuid>`，生产首次运行未在本地验证）、Sentry 仅控制台（未安装 `@sentry/nextjs`）、功能状态（基础线 S0–S4；A/B/C 包未启用；SW 只缓存公共静态页/offline；无应用 cron）、真实路由表、恢复/回退步骤（停止新写入、保留 pending/回执、通过 Git 历史新提交恢复、不改写历史、浏览器本地草稿/专注不自动跨设备、授权/Upstash 不存 vault、默认不自动发消息/执行任务）、验证命令包括 test/typecheck/lint/build 与 `test:recovery`、`test:e2e`/集成需 `TEST_*` 隔离仓库。
- 应用 `CLAUDE.md` 重写为当前准确架构（页面/loader/API/operations/auth/logical day/focus/write constraints/commands), 不让它继续描述不存在的 `dashboard-content.tsx`/PIN header/POST API；说明改 Next 前读本地 docs。

V2 README 顶部状态更新为「S0–S3 已合并；S4 进行中/待复核；真实部署未授权」，不篡改历史记录。

- [ ] **Step 3: 添加无秘密 CI workflow**

Create `.github/workflows/ci.yml`：

```yaml
name: CI
on:
  push:
  pull_request:

jobs:
  app:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: inspirations-farm-app
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
          cache-dependency-path: inspirations-farm-app/package-lock.json
      - run: npm ci
      - run: npm test
      - run: npm run typecheck
      - run: npm run lint
      - run: npm run build
  hermes-rollover:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - run: python3 -B -m unittest discover -s ops/hermes -v
```

说明：CI 不读取 vault secrets、不执行 integration/E2E、不部署、不修改生产 Hermes；测试仓库集成仍按本地/隔离环境执行并记录 `not-run`（若未运行）。

- [ ] **Step 4: 运行文档契约测试并提交**

Run: `npm --prefix inspirations-farm-app test`（含 docs-contract）与 typecheck/lint/build。Commit: `docs(s4): align documentation, env example and CI`.

---

### Task 3: V17 隔离恢复演练与降级契约

**Files:**
- Create: `scripts/recovery-drill.mjs`
- Create: `inspirations-farm-app/tests/recovery-contract.test.mjs`
- Create: `inspirations-farm-app/tests/support/recovery-fixture.mjs`（可选，若脚本/测试共用合成 fixture 构造）
- Modify: `inspirations-farm-app/package.json`（新增 `"test:recovery": "node ../scripts/recovery-drill.mjs"`）
- Create: `docs/plan/inspirations-farm-v2/recovery.md`

**Interfaces:**
- Consumes: existing parsers (`parseTasks`, `parseDailyNotes`, `parseInspirationFile`, `transformWikilinkImages`, `parseFocusTimerState`) 与 `ops/hermes/test_rollover.py` provider failure behavior；无网络、无模型、无生产服务调用。
- Produces: 可重复执行的恢复演练脚本；文档化降级矩阵与恢复步骤；V17 本地证据（真实外部服务/真机仍 not-run）。

- [ ] **Step 1: 写恢复/降级失败契约测试**

Create `tests/recovery-contract.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("recovery drill script isolates synthetic vault and verifies notes, ids, media and no automation", () => {
  const output = execFileSync(process.execPath, ["../scripts/recovery-drill.mjs"], { encoding: "utf8" });
  assert.match(output, /recovery-drill: passed/);
  assert.ok(!output.includes("PRIVATE_SECRET_SHOULD_NOT_APPEAR"));
});

test("recovery documentation covers degrade modes and restore boundaries", () => {
  const doc = read("../../../docs/plan/inspirations-farm-v2/recovery.md");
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
  assert.match(read("../../../ops/hermes/test_rollover.py"), /provider_failure/);
  assert.match(read("../../../ops/hermes/farm_rollover.py"), /OPENCODE_GO_API_KEY|模型配置不可用/);
});
```

Run test; Expected: FAIL script/doc missing.

- [ ] **Step 2: 实现隔离恢复演练脚本**

Create `scripts/recovery-drill.mjs`：
- 使用 `mkdtemp` 在 `os.tmpdir()` 创建隔离目录；绝不读取 `.env*` 之外的本地秘密，不读取真实 vault。
- 构造合成 vault：
  - `Journal/Daily/2026-12-24.md` 含 frontmatter date、`# 当日日程` 两个带 `^if-<uuid>` 的任务（父/子）、`## 今日杂记` 一条带 `![[Pasted image 20261224120000.png]]` 的杂记、一条普通笔记；
  - `Inspirations/2026-12-24-120000.md` 含 `type/status/priority/tags` 与 `## 追加记录`；
  - `Assets/Sources/Pasted image 20261224120000.png` 写合成 PNG magic bytes；
  - `Templates/Diary_Template.md`；另放一个 `PRIVATE_SECRET_SHOULD_NOT_APPEAR` 到 vault 外或临时 forbidden 文件，演练只复制允许的 vault 目录，验证它不会出现在恢复副本或输出。
- 模拟恢复：将允许目录复制到第二个临时恢复目录（保留文件内容与相对路径）；不运行任何任务/调度/模型。
- 校验（可导入 app 源码 parses via `--experimental-strip-types`? 脚本直接 node 无法 import .ts unless register hooks; script run via node command; use dynamic imports with `--experimental-strip-types`? package script invoking plain node; could put script in app? Simpler make script `.mjs` that reads/verifies via simple assertions and also imports TS? Node 26 default type stripping maybe disabled? We run Node 26 but package script uses node ../scripts/recovery-drill.mjs; can import TS with experimental? Better script invokes/uses pure JS verification of bytes and parses? Requirement verify readable by app: could use `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs` but package script is cwd app; command `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs scripts/recovery-drill.mjs` from root; package script run with prefix root? If run `npm --prefix inspirations-farm-app run test:recovery`, cwd app, path `./tests/register-hooks.mjs` and `../scripts/recovery-drill.mjs`; script imports `../inspirations-farm-app/src/...`? from scripts dir relative `../inspirations-farm-app`; works. Set package script: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs ../scripts/recovery-drill.mjs`. Use dynamic imports from `../inspirations-farm-app/src/lib/markdown-utils.ts` relative to script location; Node resolves. Then verify:
    - parseTasks restored daily has 2 tasks, IDs preserved, parent relationship;
    - parseDailyNotes has note and image link; transformWikilinkImages returns attachment URL; parseInspirationFile status/patches; media bytes SHA equal; no `PRIVATE_SECRET...` in restored tree/output; no model/network calls (script only fs); checks source docs? no.
- Print `recovery-drill: passed` with counts/duration only; cleanup temp dirs in finally.
- Add `docs/plan/inspirations-farm-v2/recovery.md` covering:
  - 常规回退顺序/停止写入/保留 pending_verification+回执/不改写 Git 历史/通过新 commit 恢复；
  - vault 恢复（Journal/Inspirations/Assets/Templates）；媒体引用；任务 ID；用户状态（浏览器 localStorage 草稿/专注不随 vault 恢复，需浏览器导出/保留；operationId/pending 清单；授权在环境变量/Upstash 不在 vault；排除规则/功能开关默认无额外包启用）；
  - V17 降级矩阵：模型超预算/供应商不可用（app 基线不调用模型；外部 Hermes provider fail-closed 不提交），家庭后台宕机（app 仍可日记/任务/灵感，依赖后台功能不存在/关闭），手机移动网络差/PWA 离线（API fails closed/pending，不缓存私人内容），桌面关机（手机可访问 Vercel? 本部署未验证，外部 Hermes 暂停时数据不丢；默认不自动发消息）；
  - 恢复演练命令 `npm --prefix inspirations-farm-app run test:recovery`；真实部署/真机/云恢复 not-run。
- 确保 `docs-contract` maybe checks recovery doc? no.

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app run test:recovery`、`npm --prefix inspirations-farm-app test`、`typecheck`、`lint`、`build`。Commit: `docs(s4): add isolated recovery drill and degradation procedure`.

---

### Task 4: 最终门禁、V08/V17 验证记录与发布边界

**Files:**
- Modify: `inspirations-farm-app/progress.txt`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`
- Create: `docs/plan/inspirations-farm-v2/2026-12-24-s4-verification.md`
- Modify: `inspirations-farm-app/lessons.md`（仅记录本轮真实新教训，如有）

**Interfaces:**
- Consumes: Task 1–3 全部产物与 S0–S3 验证记录；不改生产/云资源。

- [ ] **Step 1: 运行完整门禁**

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
npm --prefix inspirations-farm-app run test:recovery
python3 -B -m unittest discover -s ops/hermes -v
set -a; source .env.test.local; set +a
npm --prefix inspirations-farm-app run test:github
npm --prefix inspirations-farm-app run test:operations
npm --prefix inspirations-farm-app run test:task-operations
npm --prefix inspirations-farm-app run test:e2e
```

Expected: 全部 PASS（如某集成未运行/环境缺失，如实记 not-run，不伪造通过）。

- [ ] **Step 2: 写 Phase 4 / V08 / V17 验证记录**

在 `04-verification.md` 追加 `## 18. Phase 4 验证记录（2026-12-24）`，按实际结果记录：
- V08：首页不扫描全灵感库；`loadInspirationsFromFiles` 并发上限与单文件 timeout/parseError 隔离测试；GET 有限重试与 POST 不重试；metrics 不含正文；文档/环境/CI 契约测试；真实路由与真实构建路由表。
- V17：恢复演练输出、降级矩阵、无应用 cron/模型依赖、Hermes provider fail-closed、恢复边界。
- 命令实际输出摘要（含测试计数/提交哈希/兼容输出）。
- 未运行项：真实 Vercel 部署/WAF/Upstash/生产 Node、真实 Hermes 07:30 生产运行与部署更新、真实多标签/设备/受信离线 V12、云端灾难恢复演练、真实模型预算/供应商故障；本阶段仅在本地合成隔离演练，不代表生产上线。
- 回退说明：保留 vault 历史与任务 ID；不恢复旧写入 API/旧私人缓存；回退应用版本时保留待核对操作与回执。

创建 `docs/plan/inspirations-farm-v2/2026-12-24-s4-verification.md`（同既有结构，列明日期/环境/检查/证据/偏差/未运行/回退/下一步）。

- [ ] **Step 3: 更新进度与提交**

`progress.txt`：Done 增加 S0–S4 基础线、Rollover preflight、S4 文档/CI/恢复演练；Doing 写「Final review / awaiting release approval」；Next 写「独立复核 Phase 4 证据与决定是否申请隔离真实试用/部署（需另行授权）」；Bugs 保留未验证生产项。Commit: `docs(verification): record phase 4 scale, docs and recovery evidence`；按约定 push；不得在没有额外授权时部署或修改生产。

---

## End of Phase 4 Plan

实施顺序 Task 1 → Task 2 → Task 3 → Task 4；每任务 RED→GREEN 并自动 commit/push；最后执行整分支独立 review，再进入收尾/合并选择。
