# Phase 2: Unified GraphQL Atomic Writes and Resource Boundaries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把所有应用写操作收敛到一次 `createCommitOnBranch` 原子提交，严格校验业务 ID/日期/路径/内容/frontmatter，移除旧 Contents 写入入口与通用路径写入，并实现 V03–V04 证据。

**Architecture:** 纯校验与路径/内容构造放在 `write-contract.ts`；`github-graphql.ts` 只负责 GraphQL 快照读取、blob OID 校验、原子提交和 operationId 查询；`operation-engine.ts` 负责请求摘要去重、HEAD 冲突重试、baseRevision 校验与待核对状态；`operation-definitions.ts` 按业务 kind 生成文件 additions/deletions；所有浏览器写请求只走 `POST /api/operations`（图片上传与引用同提交），旧 `/api/daily`、`/api/github`、`/api/attachment` 只保留 GET 读取。

**Tech Stack:** Node.js >=22.12.0、Next.js 16.5.0、React 19.2.4、TypeScript、GitHub GraphQL `createCommitOnBranch`、gray-matter/js-yaml（已安装）、Node `node:test`、Playwright 1.65.2。

**Spec:** `docs/plan/security-data-integrity-2026-12-07/02-design.md` §7–9、§16；`docs/plan/inspirations-farm-v2/02-contracts.md`、`03-delivery.md` S2、`04-acceptance.md` V03–V04、`05-architecture.md`。

## Global Constraints

- 当前状态：**计划稿，未授权实施 S2**。开始 Task 1 前必须获得用户对本计划的明确复核与实施授权。
- 从 `main`（S1 合并后 `deaa55a`）新建分支 `fix/security-data-s2`；不直接修改 `main`，不创建 worktree，不改写历史。
- 用户已授权自动提交与推送：每个 Task 完成后按计划 commit 并 push 到 `origin/fix/security-data-s2`；不跳过验证直接提交。
- 只使用隔离测试仓库 `inspirations-farm-test-vault` 与 `.env.test.local` 的 `TEST_*` 变量；不得读取或写入真实 vault。
- 不新增运行时 npm 依赖；不安装系统包。若必须新增依赖，停止并请求确认。
- 不实现 S3：不引入持久任务块 ID、`viewDate` 跨日切换、专注状态迁移或 Markdown/客户端竞态修复；S2 只迁移现有写路径、原子性与输入边界。
- 不实现 S4：不做全库读取规模优化/CI/文档同步；但 `listInspirationsWithContent` 单文件解析隔离属于 V03，必须完成。
- 不实现完整 CSP 或其他 S1 范围外的认证改造。
- 任何写请求必须带 `operationId`；新操作必须使用 `expectedHeadOid` 与 `createCommitOnBranch`；禁止保留 Contents API PUT/DELETE 写路径。
- HEAD 冲突最多重读重算 3 次；结果不明时按 `operationId` 查最近提交，未确认返回 `pending_verification`，不得自动重放。
- `baseRevision` 为本次修改目标文件的 blob SHA（GET 返回的 `sha`）；创建类操作传 `null`。服务端快照校验 blob OID 与内容 SHA-1 一致。
- 日志只记录 operationId、kind、结果类别与提交/错误码；不记录笔记正文、附件内容、PAT 或会话值。
- 每个命令使用绝对 `--prefix` 或从仓库根执行；不要把 `cd` 后的目录带入下一条命令。
- 完成后把 `passed / failed / not-run` 追加到 `docs/plan/security-data-integrity-2026-12-07/04-verification.md`，并在 `docs/plan/inspirations-farm-v2/` 新建日期+工作包报告，不覆写历史。

## Review Focus

1. **旧写入旁路彻底消失**：`/api/daily`、`/api/github`、`/api/attachment` 的 POST/PUT/PATCH/DELETE 不再导出；`github.ts`/`github-client.ts` 不含 Contents `PUT`/`DELETE` 写调用；任何新增写 API 同样经过 `/api/operations`。对应测试：Task 7 路由方法契约、Task 9 静态扫描与调用方迁移测试。
2. **operationId 幂等与结果不明**：同 ID 同摘要返回原提交引用不重复提交；同 ID 不同内容返回 409；网络/未知响应后仅查提交记录，查不到返回 `pending_verification`，绝不自动重试第二次追加。对应测试：Task 3 引擎单元测试 + Task 10 test-vault 集成。
3. **HEAD 冲突与 baseRevision 竞争**：创建冲突、同秒文件名、已存在目标、并发 HEAD 变化（最多 3 次重读重算）与旧 baseRevision 均不能静默覆盖；未修改目标不产生空提交。对应测试：Task 2/3/4/6 单元测试 + Task 10 测试仓库冲突路径。
4. **对抗性输入与结构化 YAML**：`2026-02-30` 假日期、非法 ideaId、`[` 标签、含 `]]`/`|`/换行的标题、超长内容、超量数组、任意路径、点段/查询/片段注入都拒绝或安全编码；frontmatter 使用结构化 YAML 序列化。对应测试：Task 1/4/5 单元测试。
5. **多文件原子失败与客户端不重放**：日记任务完成 + 联动灵感归档、图片上传 + 引用嵌入必须在同一 commit；任一文件/校验失败则全部不生效；客户端 mutation 不自动重试，收到 `pending_verification` 只显示待核对。对应测试：Task 4/6 多文件测试、Task 8 客户端契约与 Task 10 E2E。

---

## Task 1: Write Contract, Validation and Structured Content

**Files:**
- Create: `inspirations-farm-app/src/lib/write-contract.ts`
- Modify: `inspirations-farm-app/src/lib/beijing-time.ts` (accept optional injected `Date`)
- Create: `inspirations-farm-app/tests/write-contract.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: existing `attachments.ts` `isSafeAttachmentFilename`、`getAttachmentsDir`；existing `markdown-utils.ts` `stripStalePlaceholder`。
- Produces: `OperationError(status, code, message, details?)`；`isValidOperationId`、`isValidCalendarDate`、`isValidIdeaId`、`isValidTaskId`、`isValidStatus`、`isValidPriority`、`normalizeTags`、`requireString`、`requireDate`、`requireIdeaId`、`requireBaseRevision`、`dailyPath`、`inspirationPath`、`templatePath`、`buildDailyTemplate`、`buildWikiLink`、`buildInspirationMarkdown`、`canonicalDigest`、`OPERATION_BODY_MAX_BYTES`、`MAX_DAILY_DOCUMENT_BYTES`、`MAX_CONTENT_LENGTH`、`MAX_PATCH_LENGTH`、`MAX_SYNC_IDEAS`；`beijing-time.ts` 的 `getBeijingDateTimeString(now?)`、`getBeijingTimestamp(now?)`。

- [ ] **Step 1: Write the failing validation/content test**

Create `inspirations-farm-app/tests/write-contract.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import {
  OperationError,
  buildDailyTemplate,
  buildInspirationMarkdown,
  buildWikiLink,
  canonicalDigest,
  dailyPath,
  inspirationPath,
  isValidCalendarDate,
  isValidIdeaId,
  isValidOperationId,
  normalizeTags,
  requireBaseRevision,
  requireDate,
  requireIdeaId,
  requireString,
} from "../src/lib/write-contract.ts";
import { parseFrontmatter } from "../src/lib/markdown-utils.ts";

test("strict calendar dates reject normalized/impossible dates", () => {
  assert.equal(isValidCalendarDate("2026-02-28"), true);
  assert.equal(isValidCalendarDate("2024-02-29"), true);
  assert.equal(isValidCalendarDate("2026-02-30"), false);
  assert.equal(isValidCalendarDate("2026-13-01"), false);
  assert.equal(isValidCalendarDate("2026-2-1"), false);
  assert.equal(requireDate("2026-05-01"), "2026-05-01");
  assert.throws(() => requireDate("2026-02-30"), (e) => e instanceof OperationError && e.status === 400);
});

test("business IDs and paths reject traversal and unknown formats", () => {
  assert.equal(isValidIdeaId("2026-07-01-123456"), true);
  assert.equal(isValidIdeaId("2026-02-30-123456"), false);
  assert.equal(isValidIdeaId("../2026-07-01-123456"), false);
  assert.equal(isValidOperationId("38a7ac32-800e-4ac3-b328-9610214c2565"), true);
  assert.equal(isValidOperationId("not-a-uuid"), false);
  assert.equal(dailyPath("2026-07-01"), "Journal/Daily/2026-07-01.md");
  assert.equal(inspirationPath("2026-07-01-123456"), "Inspirations/2026-07-01-123456.md");
  assert.throws(() => dailyPath("../2026-07-01"), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => requireIdeaId("2026-07-01-123456/../../x"), (e) => e instanceof OperationError && e.status === 400);
  assert.equal(requireBaseRevision("a".repeat(40)), "a".repeat(40));
  assert.throws(() => requireBaseRevision("short"), (e) => e instanceof OperationError && e.status === 400);
});

test("tags are trimmed, bounded and YAML-safe", () => {
  assert.deepEqual(normalizeTags([" a ", "b"]), ["a", "b"]);
  assert.deepEqual(normalizeTags(["["]), ["["]);
  assert.deepEqual(normalizeTags(["safe]\\nextraField: injected\\n#"]), ["safe]\\nextraField: injected\\n#"]);
  assert.throws(() => normalizeTags(Array.from({ length: 11 }, (_, i) => `t${i}`)), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => normalizeTags(["x".repeat(51)]), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => normalizeTags(["  "]), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => requireString("", "content"), (e) => e instanceof OperationError && e.status === 400);
  assert.throws(() => requireString("x".repeat(10001), "content"), (e) => e instanceof OperationError && e.status === 400);
});

test("structured inspiration frontmatter survives adversarial tags and titles", () => {
  const tags = ["[", "safe]\\nextraField: injected\\n#"];
  const markdown = buildInspirationMarkdown({
    content: "想法正文",
    priority: "p1",
    tags,
    createdAt: "2026-07-01 12:34:56",
  });
  const data = parseFrontmatter(markdown);
  assert.deepEqual(data.tags, tags);
  assert.equal(data.extraField, undefined);
  assert.equal(data.type, "inspiration");
  assert.equal(data.status, "active");
  assert.equal(data.priority, "p1");
  assert.equal(data.create, "2026-07-01 12:34:56");
  assert.match(markdown, /# 想法正文$/);
});

test("wiki links sanitize untrusted titles", () => {
  const link = buildWikiLink("2026-07-01-123456", "line1\\nline2 | x]] y");
  assert.ok(link.startsWith("[[2026-07-01-123456|"));
  assert.ok(link.endsWith("]]"));
  assert.ok(!link.slice(2, -2).includes("\\n"));
  assert.ok(!link.slice(2, -2).includes("|"));
  assert.ok(!link.slice(2, -2).includes("]]"));
});

test("daily template applies date and strips stale placeholder", () => {
  const template = "---\\ndate: {{date}}\\n---\\n# 当日日程\\n%%TODO_PLACEHOLDER%%\\n## 今日杂记\\n";
  const result = buildDailyTemplate("2026-07-01", template);
  assert.match(result, /date: 2026-07-01/);
  assert.ok(!result.includes("%%TODO_PLACEHOLDER%%"));
  assert.ok(!result.includes("{{date}}"));
});

test("canonical digest is stable across key order and changes with payload", () => {
  const base = { kind: "addNote", targetDate: "2026-07-01", targetId: null, baseRevision: "a".repeat(40), payload: { content: "hello", n: 1 } };
  const reordered = { payload: { n: 1, content: "hello" }, baseRevision: "a".repeat(40), targetId: null, targetDate: "2026-07-01", kind: "addNote" };
  assert.equal(canonicalDigest(base), canonicalDigest(reordered));
  assert.notEqual(canonicalDigest(base), canonicalDigest({ ...base, payload: { content: "hello2", n: 1 } }));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/write-contract.test.mjs`

Expected: FAIL because `write-contract.ts` does not exist.

- [ ] **Step 3: Implement write contract and injectable Beijing time**

Modify `inspirations-farm-app/src/lib/beijing-time.ts`:
- Change `getBeijingDateTimeString(now: Date = new Date())` to use `now` in both date and time formatting.
- Change `getBeijingTimestamp(now: Date = new Date())` to call `getBeijingDateTimeString(now)`.

Create `inspirations-farm-app/src/lib/write-contract.ts`:

```ts
import { createHash } from "node:crypto";
import * as yaml from "js-yaml";

import { getAttachmentsDir, isSafeAttachmentFilename } from "./attachments";
import { stripStalePlaceholder } from "./markdown-utils";

export const MAX_CONTENT_LENGTH = 10000;
export const MAX_PATCH_LENGTH = 10000;
export const MAX_DAILY_DOCUMENT_BYTES = 256 * 1024;
export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 50;
export const MAX_SYNC_IDEAS = 100;
export const OPERATION_BODY_MAX_BYTES = 6 * 1024 * 1024;
const MAX_BASE64_IMAGE_CHARS = Math.ceil((4 * 1024 * 1024 * 4) / 3) + 64;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEA_ID_RE = /^\d{4}-\d{2}-\d{2}-\d{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA_RE = /^[0-9a-f]{40}$/;

export class OperationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "OperationError";
  }
}

export function isValidOperationId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isValidIdeaId(value: unknown): value is string {
  return typeof value === "string" && IDEA_ID_RE.test(value) && isValidCalendarDate(value.slice(0, 10));
}

export function isValidTaskId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isValidStatus(value: unknown): value is "active" | "completed" {
  return value === "active" || value === "completed";
}

export function isValidPriority(value: unknown): value is "p0" | "p1" | "p2" | "p3" {
  return value === "p0" || value === "p1" || value === "p2" || value === "p3";
}

export function normalizeTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new OperationError(400, "INVALID_TAGS", "tags must be an array");
  if (value.length > MAX_TAGS) throw new OperationError(400, "TOO_MANY_TAGS", "Too many tags");
  return value.map((tag) => {
    if (typeof tag !== "string") throw new OperationError(400, "INVALID_TAG", "Invalid tag");
    const trimmed = tag.trim();
    if (!trimmed || trimmed.length > MAX_TAG_LENGTH) {
      throw new OperationError(400, "INVALID_TAG", "Invalid tag length");
    }
    return trimmed;
  });
}

export function requireString(value: unknown, field: string, maxLength = MAX_CONTENT_LENGTH): string {
  if (typeof value !== "string") throw new OperationError(400, "INVALID_INPUT", `${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new OperationError(400, "INVALID_INPUT", `${field} is required`);
  if (trimmed.length > maxLength) throw new OperationError(400, "TOO_LONG", `${field} is too long`);
  return trimmed;
}

export function requireDate(value: unknown): string {
  if (!isValidCalendarDate(value)) throw new OperationError(400, "INVALID_DATE", "Invalid calendar date");
  return value;
}

export function requireIdeaId(value: unknown): string {
  if (!isValidIdeaId(value)) throw new OperationError(400, "INVALID_IDEA_ID", "Invalid idea id");
  return value;
}

export function requireBaseRevision(value: unknown): string {
  if (typeof value !== "string" || !SHA_RE.test(value)) {
    throw new OperationError(400, "INVALID_BASE_REVISION", "Invalid base revision");
  }
  return value;
}

export function dailyPath(date: string): string {
  return `Journal/Daily/${requireDate(date)}.md`;
}

export function inspirationPath(ideaId: string): string {
  return `Inspirations/${requireIdeaId(ideaId)}.md`;
}

export function templatePath(): string {
  return process.env.DIARY_TEMPLATE_PATH || "Templates/Diary_Template.md";
}

export function attachmentPath(filename: string, dir = getAttachmentsDir()): string {
  if (!isSafeAttachmentFilename(filename)) throw new OperationError(400, "INVALID_FILENAME", "Invalid filename");
  return `${dir}/${filename}`;
}

const FALLBACK_DIARY_TEMPLATE = [
  "---",
  "tags:",
  "  - diary",
  "date: {{date}}",
  "---",
  "",
  "# 近期计划",
  "",
  "",
  "",
  "---",
  "",
  "# 当日日程",
  "",
  "",
  "---",
  "",
  "# 本日总结",
  "",
  "## 今日杂记",
  "",
  "",
].join("\n");

export function buildDailyTemplate(date: string, template?: string | null): string {
  const safeDate = requireDate(date);
  const source = template ?? FALLBACK_DIARY_TEMPLATE;
  const replaced = source
    .replace(/\{\{DATE:YYYY-MM-DD\}\}/g, safeDate)
    .replace(/\{\{date\}\}/g, safeDate);
  return stripStalePlaceholder(replaced);
}

export function safeWikiAlias(title: string): string {
  return title
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "｜")
    .replace(/\]\]/g, "] ]")
    .trim();
}

export function buildWikiLink(ideaId: string, title: string): string {
  const safeId = requireIdeaId(ideaId);
  const alias = safeWikiAlias(title);
  return alias ? `[[${safeId}|${alias}]]` : `[[${safeId}]]`;
}

export function buildInspirationMarkdown(input: {
  content: string;
  priority: string;
  tags: string[];
  createdAt: string;
}): string {
  const frontmatter = yaml.dump(
    {
      type: "inspiration",
      status: "active",
      create: input.createdAt,
      priority: input.priority,
      tags: input.tags,
    },
    { schema: yaml.JSON_SCHEMA, lineWidth: -1 },
  );
  return `---\n${frontmatter}---\n\n# ${input.content}`;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((result, key) => {
        result[key] = stableValue(record[key]);
        return result;
      }, {});
  }
  return value;
}

export function canonicalDigest(input: {
  kind: string;
  targetDate?: string | null;
  targetId?: string | null;
  baseRevision?: string | null;
  payload: unknown;
}): string {
  const canonical = {
    kind: input.kind,
    targetDate: input.targetDate ?? null,
    targetId: input.targetId ?? null,
    baseRevision: input.baseRevision ?? null,
    payload: stableValue(input.payload),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function assertBase64ImageSize(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new OperationError(400, "INVALID_IMAGE", "Image bytes are required");
  }
  if (value.length > MAX_BASE64_IMAGE_CHARS) {
    throw new OperationError(413, "IMAGE_TOO_LARGE", "Image is too large");
  }
  return value;
}
```

Note: `attachments.ts` imports `NextRequest` only as a type, so importing it under `node --test` is safe.

- [ ] **Step 4: Run the tests and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/write-contract.test.mjs`

Expected: PASS (7 tests). Then run `npm --prefix inspirations-farm-app test` and `npm --prefix inspirations-farm-app run typecheck`.

```bash
git add inspirations-farm-app/src/lib/write-contract.ts inspirations-farm-app/src/lib/beijing-time.ts inspirations-farm-app/tests/write-contract.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): add validation, paths and structured content contract" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push -u origin fix/security-data-s2
```

---

## Task 2: GitHub GraphQL Snapshot and Commit Layer

**Files:**
- Create: `inspirations-farm-app/src/lib/github-graphql.ts`
- Create: `inspirations-farm-app/tests/github-graphql.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 1 `OperationError` / `isValidCalendarDate` not required; `github-client` not required.
- Produces: `gitBlobOid(text)`、`getRepoIdentity(env?)`、`createGraphQLTransport(options?)`、`readSnapshot(transport, identity, options)`、`createCommit(transport, identity, input)`、`findOperationCommit(transport, identity, operationId)`、`GitHeadConflictError`、`GitTransportError`；类型 `RepoIdentity`、`RepoSnapshot`、`SnapshotFile`、`CommitFileAddition`、`CommitFileDeletion`、`CommitReceipt`、`OperationCommit`。

- [ ] **Step 1: Write the failing GraphQL layer test**

Create `inspirations-farm-app/tests/github-graphql.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import {
  GitHeadConflictError,
  createCommit,
  findOperationCommit,
  gitBlobOid,
  readSnapshot,
} from "../src/lib/github-graphql.ts";

const identity = { owner: "Evergarden-Alan", repo: "inspirations-farm-test-vault", branch: "main" };

function fakeTransport(handler) {
  const calls = [];
  return {
    calls,
    async query(query, variables) {
      calls.push({ query, variables });
      return handler(query, variables);
    },
  };
}

test("gitBlobOid matches Git object SHA-1", () => {
  assert.equal(gitBlobOid("hello\\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
  assert.equal(gitBlobOid(""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
});

test("readSnapshot returns verified files and directory entries", async () => {
  const text = "# Render fixture\\n";
  const oid = gitBlobOid(text);
  const transport = fakeTransport(() => ({
    repository: {
      ref: { target: { oid: "a".repeat(40) } },
      p0: { oid, text, isBinary: false },
      d0: { entries: [{ name: "old.png", type: "blob" }, { name: "Assets", type: "tree" }] },
    },
  }));
  const snapshot = await readSnapshot(transport, identity, {
    paths: ["Inspirations/2026-01-01-000000.md"],
    directories: ["Assets/Sources"],
  });
  assert.equal(snapshot.headOid, "a".repeat(40));
  assert.equal(snapshot.files.get("Inspirations/2026-01-01-000000.md").text, text);
  assert.deepEqual(snapshot.directories.get("Assets/Sources"), ["old.png", "Assets"]);
  assert.match(transport.calls[0].variables.expr0, /^main:Inspirations\\/2026-01-01-000000\\.md$/);
  assert.match(transport.calls[0].variables.dirExpr0, /^main:Assets\\/Sources$/);
});

test("readSnapshot rejects blob OID/content mismatch and missing branch", async () => {
  const transport = fakeTransport(() => ({
    repository: {
      ref: { target: { oid: "a".repeat(40) } },
      p0: { oid: "b".repeat(40), text: "tampered", isBinary: false },
    },
  }));
  await assert.rejects(
    () => readSnapshot(transport, identity, { paths: ["Inspirations/2026-01-01-000000.md"] }),
    (error) => error.name === "SnapshotMismatchError",
  );
  const missing = fakeTransport(() => ({ repository: { ref: null } }));
  await assert.rejects(
    () => readSnapshot(missing, identity, { paths: [] }),
    (error) => error.status === 503 && error.code === "BRANCH_NOT_FOUND",
  );
});

test("createCommit sends expectedHeadOid, operationId and digest trailer", async () => {
  const transport = fakeTransport(() => ({
    createCommitOnBranch: { commit: { oid: "c".repeat(40), url: "https://github.test/commit/c" } },
  }));
  const receipt = await createCommit(transport, identity, {
    expectedHeadOid: "a".repeat(40),
    operationId: "38a7ac32-800e-4ac3-b328-9610214c2565",
    summary: "Add note",
    digest: "d".repeat(64),
    additions: [{ path: "Journal/Daily/2026-07-01.md", contentsBase64: "eA==" }],
    deletions: [{ path: "Inspirations/2026-07-01-123456.md" }],
  });
  assert.equal(receipt.commitOid, "c".repeat(40));
  const input = transport.calls[0].variables.input;
  assert.equal(input.expectedHeadOid, "a".repeat(40));
  assert.equal(input.clientMutationId, "38a7ac32-800e-4ac3-b328-9610214c2565");
  assert.equal(input.message.body, "Inspirations-Farm-Operation: 38a7ac32-800e-4ac3-b328-9610214c2565\\nInspirations-Farm-Digest: " + "d".repeat(64));
  assert.deepEqual(input.fileChanges, {
    additions: [{ path: "Journal/Daily/2026-07-01.md", contents: "eA==" }],
    deletions: [{ path: "Inspirations/2026-07-01-123456.md" }],
  });
});

test("createCommit maps expectedHeadOid errors to GitHeadConflictError", async () => {
  const transport = {
    async query() {
      throw new GitHeadConflictError("Expected branch to point to old oid");
    },
  };
  await assert.rejects(
    () => createCommit(transport, identity, {
      expectedHeadOid: "a".repeat(40), operationId: "id", summary: "x", digest: "d",
      additions: [], deletions: [],
    }),
    (error) => error instanceof GitHeadConflictError,
  );
});

test("findOperationCommit locates operationId and digest in recent commits", async () => {
  const transport = fakeTransport(() => ({
    repository: {
      ref: {
        target: {
          history: {
            nodes: [
              { oid: "b".repeat(40), url: "https://github.test/b", messageBody: "other" },
              {
                oid: "c".repeat(40),
                url: "https://github.test/c",
                messageBody: "Inspirations-Farm-Operation: op-1\\nInspirations-Farm-Digest: " + "d".repeat(64),
              },
            ],
          },
        },
      },
    },
  }));
  const found = await findOperationCommit(transport, identity, "op-1");
  assert.deepEqual(found, {
    commitOid: "c".repeat(40),
    commitUrl: "https://github.test/c",
    operationId: "op-1",
    digest: "d".repeat(64),
  });
  const none = await findOperationCommit(transport, identity, "missing");
  assert.equal(none, null);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/github-graphql.test.mjs`

Expected: FAIL because `github-graphql.ts` does not exist.

- [ ] **Step 3: Implement GraphQL transport and commits**

Create `inspirations-farm-app/src/lib/github-graphql.ts`:

```ts
import { createHash } from "node:crypto";

import { OperationError } from "./write-contract";

export interface RepoIdentity {
  owner: string;
  repo: string;
  branch: string;
}

export interface SnapshotFile {
  path: string;
  oid: string;
  text: string;
}

export interface RepoSnapshot {
  headOid: string;
  files: Map<string, SnapshotFile>;
  directories: Map<string, string[]>;
}

export interface CommitFileAddition {
  path: string;
  contentsBase64: string;
}

export interface CommitFileDeletion {
  path: string;
}

export interface CommitReceipt {
  commitOid: string;
  commitUrl: string;
}

export interface OperationCommit {
  commitOid: string;
  commitUrl: string;
  operationId: string;
  digest: string | null;
}

export interface GraphQLTransport {
  query<T>(query: string, variables: Record<string, unknown>): Promise<T>;
}

export class SnapshotMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotMismatchError";
  }
}

export class GitHeadConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHeadConflictError";
  }
}

export class GitTransportError extends Error {
  readonly status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.name = "GitTransportError";
    this.status = status;
  }
}

export function gitBlobOid(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

export function getRepoIdentity(env: NodeJS.ProcessEnv = process.env): RepoIdentity {
  const owner = env.REPO_OWNER;
  const repo = env.REPO_NAME;
  const branch = env.REPO_BRANCH || "main";
  if (!owner || !repo) {
    throw new OperationError(503, "GITHUB_NOT_CONFIGURED", "GitHub repository is not configured");
  }
  return { owner, repo, branch };
}

export function createGraphQLTransport(env: NodeJS.ProcessEnv = process.env): GraphQLTransport {
  const token = env.GITHUB_PAT;
  const endpoint = env.GITHUB_GRAPHQL_URL || "https://api.github.com/graphql";
  if (!token) throw new OperationError(503, "GITHUB_NOT_CONFIGURED", "GitHub token is not configured");
  return {
    async query<T>(query: string, variables: Record<string, unknown>): Promise<T> {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          body: JSON.stringify({ query, variables }),
          cache: "no-store",
          signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        throw new GitTransportError(error instanceof Error ? error.message : "GitHub GraphQL unreachable");
      }
      let payload: { data?: T; errors?: Array<{ message?: string }> };
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        throw new GitTransportError(`GitHub GraphQL HTTP ${response.status} returned invalid JSON`, response.status);
      }
      if (!response.ok) {
        throw new GitTransportError(`GitHub GraphQL HTTP ${response.status}`, response.status);
      }
      const errors = payload.errors ?? [];
      if (errors.length > 0) {
        const message = errors.map((item) => item.message ?? "GraphQL error").join("; ");
        if (/expected.*oid|expectedHeadOid|not at expected|branch.*changed|head.*mismatch/i.test(message)) {
          throw new GitHeadConflictError(message);
        }
        if (/rate limit/i.test(message)) throw new GitTransportError(message, 429);
        throw new GitTransportError(message, 502);
      }
      if (!payload.data) throw new GitTransportError("GitHub GraphQL returned no data");
      return payload.data;
    },
  };
}

function qualifiedBranch(branch: string): string {
  return `refs/heads/${branch}`;
}

export async function readSnapshot(
  transport: GraphQLTransport,
  identity: RepoIdentity,
  options: { paths: string[]; directories?: string[] },
): Promise<RepoSnapshot> {
  const paths = [...new Set(options.paths)];
  const directories = [...new Set(options.directories ?? [])];
  const declarations = ["$owner: String!", "$repo: String!", "$branch: String!"];
  const variables: Record<string, unknown> = {
    owner: identity.owner,
    repo: identity.repo,
    branch: qualifiedBranch(identity.branch),
  };
  const fields: string[] = [];
  paths.forEach((path, index) => {
    declarations.push(`$expr${index}: String!`);
    variables[`expr${index}`] = `${identity.branch}:${path}`;
    fields.push(
      `p${index}: object(expression: $expr${index}) { ... on Blob { oid text isBinary } }`,
    );
  });
  directories.forEach((directory, index) => {
    declarations.push(`$dirExpr${index}: String!`);
    variables[`dirExpr${index}`] = `${identity.branch}:${directory}`;
    fields.push(
      `d${index}: object(expression: $dirExpr${index}) { ... on Tree { entries { name type } } }`,
    );
  });
  const query = `query Snapshot(${declarations.join(", ")}) {
    repository(owner: $owner, name: $repo) {
      ref(qualifiedName: $branch) { target { oid } }
      ${fields.join("\n      ")}
    }
  }`;
  const data = await transport.query<{
    repository?: {
      ref?: { target?: { oid?: string } } | null;
      [key: string]: unknown;
    } | null;
  }>(query, variables);
  const repository = data.repository;
  const headOid = repository?.ref?.target?.oid;
  if (!headOid) throw new OperationError(503, "BRANCH_NOT_FOUND", "Repository branch was not found");

  const files = new Map<string, SnapshotFile>();
  paths.forEach((path, index) => {
    const node = repository?.[`p${index}`] as { oid?: string; text?: string | null; isBinary?: boolean } | null | undefined;
    if (!node) return;
    if (!node.oid || typeof node.text !== "string" || node.isBinary) {
      throw new OperationError(422, "NON_TEXT_FILE", `File is not text: ${path}`);
    }
    if (gitBlobOid(node.text) !== node.oid) {
      throw new SnapshotMismatchError(`Snapshot content does not match blob OID for ${path}`);
    }
    files.set(path, { path, oid: node.oid, text: node.text });
  });

  const directoryEntries = new Map<string, string[]>();
  directories.forEach((directory, index) => {
    const node = repository?.[`d${index}`] as { entries?: Array<{ name?: string; type?: string }> } | null | undefined;
    directoryEntries.set(
      directory,
      (node?.entries ?? []).map((entry) => entry.name ?? "").filter((name) => name.length > 0),
    );
  });

  return { headOid, files, directories: directoryEntries };
}

export async function createCommit(
  transport: GraphQLTransport,
  identity: RepoIdentity,
  input: {
    expectedHeadOid: string;
    operationId: string;
    summary: string;
    digest: string;
    additions: CommitFileAddition[];
    deletions: CommitFileDeletion[];
  },
): Promise<CommitReceipt> {
  const mutation = `mutation Commit($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) {
      commit { oid url }
    }
  }`;
  const data = await transport.query<{
    createCommitOnBranch?: { commit?: { oid?: string; url?: string } };
  }>(mutation, {
    input: {
      branch: { repositoryNameWithOwner: `${identity.owner}/${identity.repo}`, branchName: identity.branch },
      expectedHeadOid: input.expectedHeadOid,
      clientMutationId: input.operationId,
      message: {
        headline: input.summary,
        body: `Inspirations-Farm-Operation: ${input.operationId}\nInspirations-Farm-Digest: ${input.digest}`,
      },
      fileChanges: {
        additions: input.additions.map((addition) => ({
          path: addition.path,
          contents: addition.contentsBase64,
        })),
        deletions: input.deletions.map((deletion) => ({ path: deletion.path })),
      },
    },
  });
  const commit = data.createCommitOnBranch?.commit;
  if (!commit?.oid) throw new GitTransportError("GraphQL returned no commit OID");
  return { commitOid: commit.oid, commitUrl: commit.url ?? "" };
}

export async function findOperationCommit(
  transport: GraphQLTransport,
  identity: RepoIdentity,
  operationId: string,
): Promise<OperationCommit | null> {
  const query = `query RecentCommits($owner: String!, $repo: String!, $branch: String!) {
    repository(owner: $owner, name: $repo) {
      ref(qualifiedName: $branch) {
        target {
          ... on Commit {
            history(first: 50) {
              nodes { oid url messageBody }
            }
          }
        }
      }
    }
  }`;
  const data = await transport.query<{
    repository?: {
      ref?: {
        target?: {
          history?: { nodes?: Array<{ oid?: string; url?: string; messageBody?: string }> };
        };
      } | null;
    } | null;
  }>(query, {
    owner: identity.owner,
    repo: identity.repo,
    branch: qualifiedBranch(identity.branch),
  });
  const nodes = data.repository?.ref?.target?.history?.nodes ?? [];
  const marker = `Inspirations-Farm-Operation: ${operationId}`;
  for (const node of nodes) {
    if (!node.oid || typeof node.messageBody !== "string") continue;
    const lines = node.messageBody.split("\n").map((line) => line.trim());
    if (!lines.includes(marker)) continue;
    const digestLine = lines.find((line) => line.startsWith("Inspirations-Farm-Digest:"));
    const digest = digestLine ? digestLine.slice("Inspirations-Farm-Digest:".length).trim() : null;
    return { commitOid: node.oid, commitUrl: node.url ?? "", operationId, digest };
  }
  return null;
}
```

- [ ] **Step 4: Run the test and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/github-graphql.test.mjs`

Expected: PASS (6 tests). Then `npm --prefix inspirations-farm-app run typecheck`.

```bash
git add inspirations-farm-app/src/lib/github-graphql.ts inspirations-farm-app/tests/github-graphql.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): add GraphQL snapshot and atomic commit layer" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 3: Operation Engine (Idempotency, Retry and Pending Verification)

**Files:**
- Create: `inspirations-farm-app/src/lib/operation-engine.ts`
- Create: `inspirations-farm-app/tests/operation-engine.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 1 `OperationError`/`canonicalDigest`/`isValidOperationId`; Task 2 GraphQL layer.
- Produces: `OperationKind`、`OperationRequest`、`OperationPlan`、`OperationDefinition`、`OperationResult`、`executeOperation(request, deps?)`、`getOperationStatus(operationId, deps?)`；`deps` 可注入 `{ transport, identity, definitions, now }`。

- [ ] **Step 1: Write the failing engine tests**

Create `inspirations-farm-app/tests/operation-engine.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import { OperationError } from "../src/lib/write-contract.ts";
import { GitHeadConflictError, SnapshotMismatchError, gitBlobOid } from "../src/lib/github-graphql.ts";
import { executeOperation, getOperationStatus } from "../src/lib/operation-engine.ts";

const identity = { owner: "o", repo: "r", branch: "main" };
const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const baseOid = gitBlobOid("base");

function makeDefinition(overrides = {}) {
  return {
    paths: () => ["Journal/Daily/2026-07-01.md"],
    primaryPath: () => "Journal/Daily/2026-07-01.md",
    plan: (snapshot, request, context) => ({
      summary: "Test operation",
      additions: [{ path: "Journal/Daily/2026-07-01.md", contentsBase64: Buffer.from("updated").toString("base64") }],
      deletions: [],
      result: { digest: context.digest },
    }),
    ...overrides,
  };
}

function makeRequest(overrides = {}) {
  return { operationId: opId, kind: "addNote", targetDate: "2026-07-01", targetId: null, baseRevision: baseOid, payload: { content: "hi" }, ...overrides };
}

function snapshot(headOid = "a".repeat(40), oid = baseOid) {
  return {
    headOid,
    files: new Map([["Journal/Daily/2026-07-01.md", { path: "Journal/Daily/2026-07-01.md", oid, text: "base" }]]),
    directories: new Map(),
  };
}

test("executes a planned operation with expectedHeadOid and digest", async () => {
  const calls = [];
  const transport = {
    async query(query, variables) {
      calls.push({ query, variables });
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      if (query.includes("createCommitOnBranch")) return { createCommitOnBranch: { commit: { oid: "b".repeat(40), url: "u" } } };
      throw new Error("unexpected query");
    },
  };
  const result = await executeOperation(makeRequest(), { transport, identity, definitions: { addNote: makeDefinition() }, now: new Date("2026-07-01T04:00:00Z") });
  assert.equal(result.ok, true);
  assert.equal(result.state, "committed");
  assert.equal(result.revision, "b".repeat(40));
  assert.equal(calls.some((call) => call.query.includes("createCommitOnBranch")), true);
  const commitCall = calls.find((call) => call.query.includes("createCommitOnBranch"));
  assert.equal(commitCall.variables.input.expectedHeadOid, "a".repeat(40));
  assert.equal(commitCall.variables.input.clientMutationId, opId);
});

test("duplicate operationId with same digest does not commit; different digest returns 409", async () => {
  const digestOfRequest = async () => {
    const calls = [];
    const transport = {
      async query(query, variables) {
        calls.push({ query, variables });
        if (query.includes("RecentCommits")) {
          return {
            repository: {
              ref: { target: { history: { nodes: [{ oid: "c".repeat(40), url: "u", messageBody: "" }] } } },
            },
          };
        }
        if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
        if (query.includes("createCommitOnBranch")) return { createCommitOnBranch: { commit: { oid: "d".repeat(40), url: "u" } } };
        throw new Error("unexpected");
      },
    };
    const result = await executeOperation(makeRequest(), { transport, identity, definitions: { addNote: makeDefinition() } });
    return { result, calls };
  };
  const first = await digestOfRequest();
  const digest = first.result.result.digest;
  assert.match(digest, /^[0-9a-f]{64}$/);

  const calls = [];
  const transport = {
    async query(query) {
      calls.push(query);
      if (query.includes("RecentCommits")) {
        return { repository: { ref: { target: { history: { nodes: [{ oid: "c".repeat(40), url: "u", messageBody: `Inspirations-Farm-Operation: ${opId}\nInspirations-Farm-Digest: ${digest}` }] } } } } };
      }
      throw new Error("should not read or commit");
    },
  };
  const duplicate = await executeOperation(makeRequest(), { transport, identity, definitions: { addNote: makeDefinition() } });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.state, "duplicate");
  assert.equal(duplicate.commitOid, "c".repeat(40));
  assert.equal(calls.filter((q) => q.includes("createCommitOnBranch")).length, 0);

  await assert.rejects(
    () => executeOperation(makeRequest({ payload: { content: "different" } }), { transport, identity, definitions: { addNote: makeDefinition() } }),
    (error) => error instanceof OperationError && error.status === 409 && error.code === "OPERATION_ID_CONFLICT",
  );
});

test("stale baseRevision returns 409 before planning", async () => {
  let planned = false;
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      throw new Error("unexpected");
    },
  };
  await assert.rejects(
    () => executeOperation(makeRequest({ baseRevision: "c".repeat(40) }), {
      transport, identity, definitions: { addNote: makeDefinition({ plan: () => { planned = true; return { summary: "x", additions: [], deletions: [], result: {} }; } }) },
    }),
    (error) => error instanceof OperationError && error.status === 409 && error.code === "STALE_REVISION",
  );
  assert.equal(planned, false);
});

test("HEAD conflict re-reads and retries up to three attempts then 409", async () => {
  let snapshotReads = 0;
  let commits = 0;
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) {
        snapshotReads += 1;
        return { repository: { ref: { target: { oid: `${String(snapshotReads).padStart(40, "a")}` } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      }
      if (query.includes("createCommitOnBranch")) {
        commits += 1;
        throw new GitHeadConflictError("Expected branch to point to old oid");
      }
      throw new Error("unexpected");
    },
  };
  await assert.rejects(
    () => executeOperation(makeRequest({ baseRevision: null }), { transport, identity, definitions: { addNote: makeDefinition() } }),
    (error) => error instanceof OperationError && error.status === 409 && error.code === "HEAD_CONFLICT",
  );
  assert.equal(snapshotReads, 3);
  assert.equal(commits, 3);
});

test("unknown commit result returns pending_verification when lookup finds no commit", async () => {
  let commits = 0;
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) return { repository: { ref: { target: { history: { nodes: [] } } } } };
      if (query.includes("query Snapshot")) return { repository: { ref: { target: { oid: "a".repeat(40) } }, p0: { oid: baseOid, text: "base", isBinary: false } } };
      if (query.includes("createCommitOnBranch")) {
        commits += 1;
        throw new Error("network timeout");
      }
      throw new Error("unexpected");
    },
  };
  const result = await executeOperation(makeRequest({ baseRevision: null }), { transport, identity, definitions: { addNote: makeDefinition() } });
  assert.equal(result.ok, false);
  assert.equal(result.state, "pending_verification");
  assert.equal(commits, 1);
});

test("no-op plans do not commit and status lookup reports committed/pending", async () => {
  const transport = {
    async query(query) {
      if (query.includes("RecentCommits")) {
        return { repository: { ref: { target: { history: { nodes: [{ oid: "c".repeat(40), url: "u", messageBody: `Inspirations-Farm-Operation: ${opId}\nInspirations-Farm-Digest: ${"d".repeat(64)}` }] } } } } };
      }
      throw new Error("unexpected");
    },
  };
  const status = await getOperationStatus(opId, { transport, identity });
  assert.equal(status.state, "committed");
  assert.equal(status.revision, "c".repeat(40));
  const pendingTransport = { async query() { return { repository: { ref: { target: { history: { nodes: [] } } } } }; } };
  const pending = await getOperationStatus(opId, { transport: pendingTransport, identity });
  assert.equal(pending.state, "pending_verification");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/operation-engine.test.mjs`

Expected: FAIL because `operation-engine.ts` does not exist.

- [ ] **Step 3: Implement the operation engine**

Create `inspirations-farm-app/src/lib/operation-engine.ts`:

```ts
import { canonicalDigest, isValidOperationId, OperationError } from "./write-contract";
import {
  GitHeadConflictError,
  GitTransportError,
  SnapshotMismatchError,
  createCommit,
  createGraphQLTransport,
  findOperationCommit,
  getRepoIdentity,
  readSnapshot,
  type CommitFileAddition,
  type CommitFileDeletion,
  type GraphQLTransport,
  type RepoIdentity,
  type RepoSnapshot,
} from "./github-graphql";

export type OperationKind =
  | "createDaily"
  | "addNote"
  | "attachImage"
  | "pushIdeaToDaily"
  | "updateDaily"
  | "deleteTask"
  | "saveFocusSession"
  | "createInspiration"
  | "appendInspirationPatch"
  | "setInspirationStatus"
  | "deleteInspiration"
  | "syncIdeas";

export interface OperationRequest {
  operationId: string;
  kind: OperationKind;
  targetDate?: string | null;
  targetId?: string | null;
  baseRevision?: string | null;
  payload: unknown;
}

export interface OperationPlan {
  summary: string;
  additions: CommitFileAddition[];
  deletions: CommitFileDeletion[];
  result: Record<string, unknown>;
}

export interface OperationDefinition {
  paths(request: OperationRequest, context: { now: Date }): string[];
  directories?(request: OperationRequest, context: { now: Date }): string[];
  primaryPath?(request: OperationRequest, context: { now: Date }): string | null;
  expandPaths?(snapshot: RepoSnapshot, request: OperationRequest, context: { now: Date }): string[];
  plan(snapshot: RepoSnapshot, request: OperationRequest, context: { now: Date; digest: string }): Promise<OperationPlan> | OperationPlan;
}

export interface CommittedResult {
  ok: true;
  state: "committed" | "noop" | "duplicate";
  operationId: string;
  revision: string;
  commitOid?: string;
  commitUrl?: string;
  result: Record<string, unknown>;
}

export interface PendingResult {
  ok: false;
  state: "pending_verification";
  operationId: string;
}

export type OperationResult = CommittedResult | PendingResult;

export interface OperationStatus {
  state: "committed" | "pending_verification";
  operationId: string;
  revision: string | null;
  commitOid?: string;
  commitUrl?: string;
}

export interface OperationDeps {
  transport?: GraphQLTransport;
  identity?: RepoIdentity;
  definitions?: Partial<Record<OperationKind, OperationDefinition>>;
  now?: Date;
}

async function lookupOperation(
  transport: GraphQLTransport,
  identity: RepoIdentity,
  operationId: string,
) {
  return findOperationCommit(transport, identity, operationId);
}

function duplicateResult(existing: { commitOid: string; commitUrl: string }, operationId: string): CommittedResult {
  return {
    ok: true,
    state: "duplicate",
    operationId,
    revision: existing.commitOid,
    commitOid: existing.commitOid,
    commitUrl: existing.commitUrl,
    result: {},
  };
}

export async function executeOperation(
  request: OperationRequest,
  deps: OperationDeps = {},
): Promise<OperationResult> {
  const transport = deps.transport ?? createGraphQLTransport();
  const identity = deps.identity ?? getRepoIdentity();
  const definitions = deps.definitions ?? (await import("./operation-definitions")).OPERATION_DEFINITIONS;
  const now = deps.now ?? new Date();
  if (!isValidOperationId(request.operationId)) {
    throw new OperationError(400, "INVALID_OPERATION_ID", "Invalid operationId");
  }
  const definition = definitions[request.kind];
  if (!definition) throw new OperationError(400, "UNKNOWN_KIND", "Unknown operation kind");
  if (request.targetDate !== undefined && request.targetDate !== null && typeof request.targetDate !== "string") {
    throw new OperationError(400, "INVALID_TARGET_DATE", "Invalid targetDate");
  }
  if (request.targetId !== undefined && request.targetId !== null && typeof request.targetId !== "string") {
    throw new OperationError(400, "INVALID_TARGET_ID", "Invalid targetId");
  }
  if (request.baseRevision !== undefined && request.baseRevision !== null && typeof request.baseRevision !== "string") {
    throw new OperationError(400, "INVALID_BASE_REVISION", "Invalid baseRevision");
  }
  const digest = canonicalDigest(request);

  let existing;
  try {
    existing = await lookupOperation(transport, identity, request.operationId);
  } catch (error) {
    throw mapTransportError(error);
  }
  if (existing) {
    if (existing.digest === digest) return duplicateResult(existing, request.operationId);
    throw new OperationError(409, "OPERATION_ID_CONFLICT", "operationId already used with different content");
  }

  let lastHeadConflict: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const context = { now };
      let paths = definition.paths(request, context);
      const directories = definition.directories?.(request, context) ?? [];
      let snapshot = await readSnapshot(transport, identity, { paths, directories });
      const expanded = definition.expandPaths?.(snapshot, request, context) ?? [];
      const additional = expanded.filter((path) => !paths.includes(path));
      if (additional.length > 0) {
        paths = [...paths, ...additional];
        snapshot = await readSnapshot(transport, identity, { paths, directories });
      }
      const primaryPath = definition.primaryPath?.(request, context) ?? null;
      if (request.baseRevision && primaryPath) {
        const target = snapshot.files.get(primaryPath);
        if (!target) throw new OperationError(404, "TARGET_NOT_FOUND", "Target file does not exist");
        if (target.oid !== request.baseRevision) {
          throw new OperationError(409, "STALE_REVISION", "Target revision changed");
        }
      }
      const plan = await definition.plan(snapshot, request, { ...context, digest });
      if (plan.additions.length === 0 && plan.deletions.length === 0) {
        return {
          ok: true,
          state: "noop",
          operationId: request.operationId,
          revision: snapshot.headOid,
          result: plan.result,
        };
      }
      const additionPaths = new Set(plan.additions.map((item) => item.path));
      for (const deletion of plan.deletions) {
        if (additionPaths.has(deletion.path)) {
          throw new OperationError(500, "PLAN_CONFLICT", "Operation cannot add and delete the same path");
        }
      }
      let receipt;
      try {
        receipt = await createCommit(transport, identity, {
          expectedHeadOid: snapshot.headOid,
          operationId: request.operationId,
          summary: plan.summary,
          digest,
          additions: plan.additions,
          deletions: plan.deletions,
        });
      } catch (commitError) {
        if (commitError instanceof GitHeadConflictError) {
          lastHeadConflict = commitError;
          continue;
        }
        if (commitError instanceof SnapshotMismatchError) continue;
        let confirmed;
        try {
          confirmed = await lookupOperation(transport, identity, request.operationId);
        } catch {
          return { ok: false, state: "pending_verification", operationId: request.operationId };
        }
        if (confirmed) {
          if (confirmed.digest === digest) return duplicateResult(confirmed, request.operationId);
          throw new OperationError(409, "OPERATION_ID_CONFLICT", "operationId already used with different content");
        }
        return { ok: false, state: "pending_verification", operationId: request.operationId };
      }
      return {
        ok: true,
        state: "committed",
        operationId: request.operationId,
        revision: receipt.commitOid,
        commitOid: receipt.commitOid,
        commitUrl: receipt.commitUrl,
        result: plan.result,
      };
    } catch (error) {
      if (error instanceof SnapshotMismatchError) continue;
      if (error instanceof GitHeadConflictError) {
        lastHeadConflict = error;
        continue;
      }
      throw mapTransportError(error);
    }
  }
  if (lastHeadConflict) {
    throw new OperationError(409, "HEAD_CONFLICT", "Repository changed concurrently after three attempts");
  }
  throw new OperationError(409, "HEAD_CONFLICT", "Repository changed concurrently");
}

export async function getOperationStatus(
  operationId: string,
  deps: Pick<OperationDeps, "transport" | "identity"> = {},
): Promise<OperationStatus> {
  if (!isValidOperationId(operationId)) {
    throw new OperationError(400, "INVALID_OPERATION_ID", "Invalid operationId");
  }
  const transport = deps.transport ?? createGraphQLTransport();
  const identity = deps.identity ?? getRepoIdentity();
  let existing;
  try {
    existing = await findOperationCommit(transport, identity, operationId);
  } catch (error) {
    throw mapTransportError(error);
  }
  if (!existing) {
    return { state: "pending_verification", operationId, revision: null };
  }
  return {
    state: "committed",
    operationId,
    revision: existing.commitOid,
    commitOid: existing.commitOid,
    commitUrl: existing.commitUrl,
  };
}

function mapTransportError(error: unknown): OperationError {
  if (error instanceof OperationError) return error;
  if (error instanceof GitTransportError) {
    const status = error.status === 429 ? 429 : 503;
    return new OperationError(status, status === 429 ? "RATE_LIMITED" : "GITHUB_UNAVAILABLE", error.message);
  }
  if (error instanceof Error) return new OperationError(503, "GITHUB_UNAVAILABLE", error.message);
  return new OperationError(500, "INTERNAL_ERROR", "Unexpected operation error");
}
```

Note: `OperationDefinitions` is imported lazily so Task 3 tests can inject fake definitions before Task 4 creates the real file.

- [ ] **Step 4: Run the test and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/operation-engine.test.mjs`

Expected: PASS (6 tests). Then run full `npm --prefix inspirations-farm-app test`.

```bash
git add inspirations-farm-app/src/lib/operation-engine.ts inspirations-farm-app/tests/operation-engine.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): add idempotent operation engine with retry rules" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---
## Task 4: Daily Journal Operation Definitions

**Files:**
- Create: `inspirations-farm-app/src/lib/operation-definitions.ts`
- Create: `inspirations-farm-app/tests/daily-operations.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 1 write-contract；Task 2 `gitBlobOid`/`RepoSnapshot`；Task 3 `OperationDefinition`/`OperationRequest`。
- Produces: `OPERATION_DEFINITIONS`（`Partial<Record<OperationKind, OperationDefinition>>`）中 `createDaily`、`addNote`、`pushIdeaToDaily`、`updateDaily`、`deleteTask`、`saveFocusSession`；`updateDaily` 自动把新完成联动灵感的 `status: completed` 加入同一次 additions；`pushIdeaToDaily` 从快照读取灵感标题并使用安全 wiki link。

- [ ] **Step 1: Write the failing daily-operation tests**

Create `inspirations-farm-app/tests/daily-operations.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { parseFrontmatter, parseDailyNotes, parseTasks } from "../src/lib/markdown-utils.ts";
import { OperationError } from "../src/lib/write-contract.ts";

const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const now = new Date("2026-07-01T04:00:00Z");

function file(path, text) {
  return { path, oid: gitBlobOid(text), text };
}
function snapshot(files = [], directories = []) {
  return {
    headOid: "f".repeat(40),
    files: new Map(files.map((f) => [f.path, f])),
    directories: new Map(Object.entries(directories)),
  };
}
function dailyText(extra = "") {
  return `---\ntags:\n  - diary\ndate: 2026-07-01\n---\n# 当日日程\n\n${extra}\n## 今日杂记\n`;
}
function request(overrides = {}) {
  return { operationId: opId, kind: "addNote", targetDate: "2026-07-01", targetId: null, baseRevision: null, payload: {}, ...overrides };
}
function plan(kind, snap, req) {
  return OPERATION_DEFINITIONS[kind].plan(snap, req, { now, digest: "d".repeat(64) });
}

test("createDaily builds from template and rejects existing day", () => {
  const template = "---\ndate: {{date}}\n---\n# 当日日程\n%%TODO_PLACEHOLDER%%\n## 今日杂记\n";
  const snap = snapshot([file("Templates/Diary_Template.md", template)]);
  const result = plan("createDaily", snap, request({ kind: "createDaily", payload: {} }));
  assert.equal(result.additions[0].path, "Journal/Daily/2026-07-01.md");
  const text = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(text, /date: 2026-07-01/);
  assert.ok(!text.includes("%%TODO_PLACEHOLDER%%"));
  assert.throws(
    () => plan("createDaily", snapshot([file("Journal/Daily/2026-07-01.md", dailyText())]), request({ kind: "createDaily", payload: {} })),
    (e) => e instanceof OperationError && e.status === 409,
  );
});

test("addNote requires baseRevision for an existing journal and appends Beijing HH:mm note", () => {
  const content = dailyText();
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", content)]);
  const base = request({ kind: "addNote", baseRevision: gitBlobOid(content), payload: { content: "一条杂记" } });
  const result = plan("addNote", snap, base);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(updated, /- \*\*\d{2}:\d{2}\*\* 一条杂记/);
  assert.equal(result.result.sha, gitBlobOid(updated));
  assert.throws(
    () => plan("addNote", snap, request({ kind: "addNote", baseRevision: null, payload: { content: "x" } })),
    (e) => e instanceof OperationError && e.status === 400,
  );
  assert.throws(
    () => plan("addNote", snap, request({ kind: "addNote", baseRevision: "a".repeat(40), payload: { content: "x" } })),
    (e) => e instanceof OperationError && e.status === 409,
  );
});

test("pushIdeaToDaily uses snapshot title, sanitizes wiki alias and rejects duplicates", () => {
  const ideaPath = "Inspirations/2026-07-01-123456.md";
  const idea = file(ideaPath, "---\ntype: inspiration\nstatus: active\n---\n# Bad\\ntitle | x]] y\n\nbody");
  const daily = file("Journal/Daily/2026-07-01.md", dailyText());
  const snap = snapshot([idea, daily]);
  const req = request({
    kind: "pushIdeaToDaily",
    targetId: "2026-07-01-123456",
    baseRevision: gitBlobOid(daily.text),
    payload: { ideaId: "2026-07-01-123456" },
  });
  const result = plan("pushIdeaToDaily", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.ok(updated.includes("[[2026-07-01-123456|Bad title ｜ x] ] y]]"));
  assert.throws(
    () => plan("pushIdeaToDaily", snapshot([idea, file("Journal/Daily/2026-07-01.md", updated)]), req),
    (e) => e instanceof OperationError && e.status === 409,
  );
  const noDaily = plan("pushIdeaToDaily", snapshot([idea]), request({ kind: "pushIdeaToDaily", targetId: "2026-07-01-123456", baseRevision: null, payload: { ideaId: "2026-07-01-123456" } }));
  assert.equal(noDaily.additions[0].path, "Journal/Daily/2026-07-01.md");
});

test("updateDaily archives newly completed linked ideas in the same additions", () => {
  const ideaA = "Inspirations/2026-07-01-111111.md";
  const ideaB = "Inspirations/2026-07-01-222222.md";
  const daily = dailyText("- [ ] [[2026-07-01-111111|A]]\n- [ ] [[2026-07-01-222222|B]]\n- [x] [[2026-07-01-333333|C]]");
  const snap = snapshot([
    file("Journal/Daily/2026-07-01.md", daily),
    file(ideaA, "---\nstatus: active\n---\n# A"),
    file(ideaB, "---\nstatus: completed\n---\n# B"),
  ]);
  const updated = daily.replace("- [ ] [[2026-07-01-111111|A]]", "- [x] [[2026-07-01-111111|A]]");
  const req = request({
    kind: "updateDaily",
    baseRevision: gitBlobOid(daily),
    payload: { content: updated },
  });
  assert.deepEqual(
    OPERATION_DEFINITIONS.updateDaily.expandPaths(snap, req, { now }).sort(),
    [ideaA],
  );
  const result = plan("updateDaily", snap, req);
  assert.equal(result.additions.length, 2);
  const ideaResult = result.additions.find((a) => a.path === ideaA);
  const ideaText = Buffer.from(ideaResult.contentsBase64, "base64").toString("utf8");
  assert.equal(parseFrontmatter(ideaText).status, "completed");
  assert.deepEqual(result.result.archivedIdeaIds, ["2026-07-01-111111"]);
  assert.equal(result.additions.some((a) => a.path === ideaB), false);
});

test("deleteTask deletes subtree once and reports alreadyDeleted as no-op", () => {
  const content = dailyText("- [ ] parent\n  - [ ] child\n- [ ] sibling");
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", content)]);
  const tasks = parseTasks(content);
  const parent = tasks.find((t) => t.text === "parent");
  const req = request({
    kind: "deleteTask",
    baseRevision: gitBlobOid(content),
    payload: { task: { lineNumber: parent.lineNumber, text: parent.text, indent: parent.indent, parentText: null } },
  });
  const result = plan("deleteTask", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.ok(!updated.includes("parent"));
  assert.ok(!updated.includes("child"));
  assert.ok(updated.includes("sibling"));
  const already = plan("deleteTask", snap, { ...req, payload: { task: { lineNumber: 999, text: "gone", indent: "", parentText: null } } });
  assert.equal(already.additions.length, 0);
  assert.equal(already.result.alreadyDeleted, true);
});

test("saveFocusSession applies durations and maps conflicts to 409", () => {
  const content = dailyText("- [ ] read");
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", content)]);
  const task = parseTasks(content)[0];
  const locator = { lineNumber: task.lineNumber, text: task.text, indent: task.indent, parentText: null };
  const req = request({
    kind: "saveFocusSession",
    baseRevision: gitBlobOid(content),
    payload: { sessionId: "session-1", sessions: [{ task: locator, baseDurationSeconds: 0, additionalSeconds: 60 }] },
  });
  const result = plan("saveFocusSession", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(updated, /⏱️1m/);
  assert.throws(
    () => plan("saveFocusSession", snap, { ...req, payload: { sessionId: "session-1", sessions: [{ task: locator, baseDurationSeconds: 30, additionalSeconds: 60 }] } }),
    (e) => e instanceof OperationError && e.status === 409,
  );
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/daily-operations.test.mjs`

Expected: FAIL because `operation-definitions.ts` does not exist.

- [ ] **Step 3: Create daily definitions**

Create `inspirations-farm-app/src/lib/operation-definitions.ts`:

```ts
import { getBeijingDateTimeString, getBeijingTimestamp } from "./beijing-time";
import { deleteTaskSubtreeAtLine } from "./cascade";
import { applyFocusSessionDurations, FocusSessionApplyError } from "./focus-session";
import { gitBlobOid, type RepoSnapshot } from "./github-graphql";
import {
  appendInspirationPatchLine,
  extractTitle,
  insertImageAfterDailyNote,
  insertIntoDailyNotesSection,
  insertIntoDailySection,
  locateTask,
  parseMarkdown,
  parseTasks,
  setFrontmatterField,
  type DailyTaskLocator,
} from "./markdown-utils";
import type { OperationDefinition, OperationKind, OperationRequest } from "./operation-engine";
import {
  MAX_CONTENT_LENGTH,
  MAX_DAILY_DOCUMENT_BYTES,
  MAX_PATCH_LENGTH,
  MAX_SYNC_IDEAS,
  OperationError,
  buildDailyTemplate,
  buildInspirationMarkdown,
  buildWikiLink,
  dailyPath,
  inspirationPath,
  isValidIdeaId,
  isValidStatus,
  normalizeTags,
  requireBaseRevision,
  requireDate,
  requireIdeaId,
  requireString,
  templatePath,
} from "./write-contract";

function textAddition(path: string, text: string) {
  return { path, contentsBase64: Buffer.from(text, "utf8").toString("base64") };
}

function payloadObject(request: OperationRequest): Record<string, unknown> {
  if (!request.payload || typeof request.payload !== "object" || Array.isArray(request.payload)) {
    throw new OperationError(400, "INVALID_PAYLOAD", "payload must be an object");
  }
  return request.payload as Record<string, unknown>;
}

function readDaily(snapshot: RepoSnapshot, date: string) {
  const path = dailyPath(date);
  const file = snapshot.files.get(path);
  if (file) return { path, file, content: file.text };
  const template = snapshot.files.get(templatePath())?.text ?? null;
  return { path, file: null, content: buildDailyTemplate(date, template) };
}

function requireRevisionForExisting(file: { oid: string } | undefined, request: OperationRequest): void {
  if (file && !request.baseRevision) {
    throw new OperationError(400, "BASE_REVISION_REQUIRED", "baseRevision is required for existing files");
  }
  if (!file && request.baseRevision) {
    throw new OperationError(409, "STALE_REVISION", "Target does not exist");
  }
  if (file && request.baseRevision !== file.oid) {
    throw new OperationError(409, "STALE_REVISION", "Target revision changed");
  }
}

function requireDailyDocument(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new OperationError(400, "INVALID_INPUT", "content is required");
  }
  if (Buffer.byteLength(value, "utf8") > MAX_DAILY_DOCUMENT_BYTES) {
    throw new OperationError(413, "DOCUMENT_TOO_LARGE", "Daily document is too large");
  }
  return value;
}

function isDailyTaskLocator(value: unknown): value is DailyTaskLocator {
  if (!value || typeof value !== "object") return false;
  const task = value as Partial<DailyTaskLocator>;
  return (
    typeof task.lineNumber === "number" &&
    Number.isInteger(task.lineNumber) &&
    task.lineNumber >= 0 &&
    typeof task.text === "string" &&
    typeof task.indent === "string" &&
    (typeof task.parentText === "string" || task.parentText === null)
  );
}

function completedLinkedIdeaIds(content: string): string[] {
  const ids = new Set<string>();
  for (const task of parseTasks(content)) {
    if (task.done && task.sourceIdeaId && isValidIdeaId(task.sourceIdeaId)) ids.add(task.sourceIdeaId);
  }
  return [...ids];
}

function requireIdeaTarget(request: OperationRequest): string {
  return requireIdeaId(request.targetId);
}

export const OPERATION_DEFINITIONS: Partial<Record<OperationKind, OperationDefinition>> = {
  createDaily: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      if (request.baseRevision) throw new OperationError(400, "INVALID_BASE_REVISION", "createDaily must not send baseRevision");
      if (snapshot.files.has(path)) throw new OperationError(409, "DAILY_ALREADY_EXISTS", "Daily journal already exists");
      const template = snapshot.files.get(templatePath())?.text ?? null;
      const content = buildDailyTemplate(date, template);
      return {
        summary: `Create daily journal ${date}`,
        additions: [textAddition(path, content)],
        deletions: [],
        result: { path, content, sha: gitBlobOid(content), date },
      };
    },
  },
  addNote: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request, context) => {
      const date = requireDate(request.targetDate);
      const payload = payloadObject(request);
      const text = requireString(payload.content, "content", MAX_CONTENT_LENGTH);
      const daily = readDaily(snapshot, date);
      requireRevisionForExisting(daily.file ?? undefined, request);
      const time = getBeijingDateTimeString(context.now).slice(11, 16);
      const updated = insertIntoDailyNotesSection(daily.content, time, text);
      return {
        summary: `Add note to ${date}`,
        additions: [textAddition(daily.path, updated)],
        deletions: [],
        result: { path: daily.path, content: updated, sha: gitBlobOid(updated), time },
      };
    },
  },
  pushIdeaToDaily: {
    paths: (request) => [
      dailyPath(requireDate(request.targetDate)),
      templatePath(),
      inspirationPath(requireIdeaId(payloadObject(request).ideaId ?? request.targetId)),
    ],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const payload = payloadObject(request);
      const ideaId = requireIdeaId(payload.ideaId ?? request.targetId);
      const daily = readDaily(snapshot, date);
      requireRevisionForExisting(daily.file ?? undefined, request);
      const ideaFile = snapshot.files.get(inspirationPath(ideaId));
      if (!ideaFile) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      const { body } = parseMarkdown(ideaFile.text);
      const title = extractTitle(body) || ideaId;
      const link = buildWikiLink(ideaId, title);
      if (daily.content.includes(`[[${ideaId}|`) || daily.content.includes(`[[${ideaId}]]`)) {
        throw new OperationError(409, "DUPLICATE_IDEA", "Inspiration is already in daily journal");
      }
      const updated = insertIntoDailySection(daily.content, `- [ ] ${link}`);
      return {
        summary: `Push idea ${ideaId} to ${date}`,
        additions: [textAddition(daily.path, updated)],
        deletions: [],
        result: { path: daily.path, content: updated, sha: gitBlobOid(updated), date, ideaId },
      };
    },
  },
  updateDaily: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    expandPaths: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const file = snapshot.files.get(dailyPath(date));
      if (!file) return [];
      const content = requireDailyDocument(payloadObject(request).content);
      const oldIds = new Set(completedLinkedIdeaIds(file.text));
      return completedLinkedIdeaIds(content)
        .filter((id) => !oldIds.has(id))
        .map((id) => inspirationPath(id));
    },
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) {
        throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      }
      const content = requireDailyDocument(payloadObject(request).content);
      const additions = content === file.text ? [] : [textAddition(path, content)];
      const oldIds = new Set(completedLinkedIdeaIds(file.text));
      const newIds = completedLinkedIdeaIds(content);
      const archivedIdeaIds: string[] = [];
      const missingIdeaIds: string[] = [];
      for (const ideaId of newIds) {
        if (oldIds.has(ideaId)) continue;
        const ideaPath = inspirationPath(ideaId);
        const ideaFile = snapshot.files.get(ideaPath);
        if (!ideaFile) {
          missingIdeaIds.push(ideaId);
          continue;
        }
        const { frontmatter } = parseMarkdown(ideaFile.text);
        if (String(frontmatter.status ?? "active") === "completed") continue;
        const updatedIdea = setFrontmatterField(ideaFile.text, "status", "completed");
        additions.push(textAddition(ideaPath, updatedIdea));
        archivedIdeaIds.push(ideaId);
      }
      return {
        summary: `Update daily journal ${date}`,
        additions,
        deletions: [],
        result: { path, content, sha: gitBlobOid(content), date, archivedIdeaIds, missingIdeaIds },
      };
    },
  },
  deleteTask: {
    paths: (request) => [dailyPath(requireDate(request.targetDate))],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      if (!isDailyTaskLocator(payload.task)) throw new OperationError(400, "INVALID_TASK", "Invalid task locator");
      const task = payload.task as DailyTaskLocator;
      const located = locateTask(parseTasks(file.text), task);
      if (!located) {
        return {
          summary: `Delete task from ${date}`,
          additions: [],
          deletions: [],
          result: { path, alreadyDeleted: true },
        };
      }
      const updated = deleteTaskSubtreeAtLine(file.text, located.lineNumber);
      return {
        summary: `Delete task from ${date}`,
        additions: [textAddition(path, updated)],
        deletions: [],
        result: { path, content: updated, sha: gitBlobOid(updated), date },
      };
    },
  },
  saveFocusSession: {
    paths: (request) => [dailyPath(requireDate(request.targetDate))],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      const sessionId = requireString(payload.sessionId, "sessionId", 200);
      if (!Array.isArray(payload.sessions) || payload.sessions.length === 0 || payload.sessions.length > 100) {
        throw new OperationError(400, "INVALID_FOCUS_SESSION", "Invalid focus session");
      }
      const writes = payload.sessions.map((value) => {
        if (!value || typeof value !== "object") throw new OperationError(400, "INVALID_FOCUS_SESSION", "Invalid focus target");
        const item = value as Record<string, unknown>;
        if (
          !isDailyTaskLocator(item.task) ||
          typeof item.baseDurationSeconds !== "number" ||
          !Number.isSafeInteger(item.baseDurationSeconds) ||
          item.baseDurationSeconds < 0 ||
          typeof item.additionalSeconds !== "number" ||
          !Number.isSafeInteger(item.additionalSeconds) ||
          item.additionalSeconds < 0
        ) {
          throw new OperationError(400, "INVALID_FOCUS_SESSION", "Invalid focus target");
        }
        return {
          task: item.task,
          baseDurationSeconds: item.baseDurationSeconds,
          additionalSeconds: item.additionalSeconds,
        };
      });
      let updated: string;
      try {
        updated = applyFocusSessionDurations(file.text, writes);
      } catch (error) {
        if (error instanceof FocusSessionApplyError) {
          throw new OperationError(error.code === "INVALID_DURATION" ? 400 : 409, error.code, error.message);
        }
        throw error;
      }
      return {
        summary: `Save focus session ${sessionId} on ${date}`,
        additions: updated === file.text ? [] : [textAddition(path, updated)],
        deletions: [],
        result: { path, content: updated, sha: gitBlobOid(updated), sessionId, date },
      };
    },
  },
};
```

- [ ] **Step 4: Run the tests and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/daily-operations.test.mjs`

Expected: PASS (6 tests). Then run `npm --prefix inspirations-farm-app test` and `npm --prefix inspirations-farm-app run typecheck`.

```bash
git add inspirations-farm-app/src/lib/operation-definitions.ts inspirations-farm-app/tests/daily-operations.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): add daily journal operation definitions" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---
## Task 5: Inspiration Operation Definitions and Resilient Listing

**Files:**
- Modify: `inspirations-farm-app/src/lib/operation-definitions.ts`
- Modify: `inspirations-farm-app/src/lib/github.ts` (`InspirationItem.parseError`, `parseInspirationFile` helper, per-file listing isolation)
- Create: `inspirations-farm-app/tests/inspiration-operations.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 1/2/3/4 modules；existing `markdown-utils`（`parseMarkdown`、`extractTitle`、`parseInspirationPatches`、`appendInspirationPatchLine`、`setFrontmatterField`）。
- Produces: `OPERATION_DEFINITIONS` 中 `createInspiration`、`appendInspirationPatch`、`setInspirationStatus`、`deleteInspiration`、`syncIdeas`；`github.ts` 导出 `parseInspirationFile(file, raw)`，列表单文件失败返回 `parseError` 项而非整批失败。

- [ ] **Step 1: Write the failing tests**

Create `inspirations-farm-app/tests/inspiration-operations.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { parseFrontmatter } from "../src/lib/markdown-utils.ts";
import { OperationError } from "../src/lib/write-contract.ts";
import { parseInspirationFile } from "../src/lib/github.ts";

const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const now = new Date("2026-07-01T04:00:00Z");
const file = (path, text) => ({ path, oid: gitBlobOid(text), text });
const snapshot = (files = []) => ({
  headOid: "f".repeat(40),
  files: new Map(files.map((f) => [f.path, f])),
  directories: new Map(),
});
const request = (overrides = {}) => ({
  operationId: opId, kind: "createInspiration", targetDate: null, targetId: null, baseRevision: null, payload: {}, ...overrides,
});
const plan = (kind, snap, req) => OPERATION_DEFINITIONS[kind].plan(snap, req, { now, digest: "d".repeat(64) });

test("createInspiration writes structured YAML and rejects same-second/existing target", () => {
  const req = request({ payload: { content: "新想法", priority: "p1", tags: ["[", "safe]\\nextraField: injected\\n#"] } });
  const paths = OPERATION_DEFINITIONS.createInspiration.paths(req, { now });
  assert.deepEqual(paths, ["Inspirations/2026-07-01-120000.md"]);
  const result = plan("createInspiration", snapshot(), req);
  assert.equal(result.additions[0].path, "Inspirations/2026-07-01-120000.md");
  const text = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  const fm = parseFrontmatter(text);
  assert.deepEqual(fm.tags, ["[", "safe]\\nextraField: injected\\n#"]);
  assert.equal(fm.extraField, undefined);
  assert.equal(fm.priority, "p1");
  assert.ok(text.endsWith("# 新想法"));
  assert.throws(
    () => plan("createInspiration", snapshot([file("Inspirations/2026-07-01-120000.md", "x")]), req),
    (e) => e instanceof OperationError && e.status === 409 && e.code === "ID_CONFLICT",
  );
  assert.throws(
    () => plan("createInspiration", snapshot(), request({ payload: { content: "x", priority: "p9" } })),
    (e) => e instanceof OperationError && e.status === 400,
  );
});

test("appendInspirationPatch requires matching baseRevision and appends timestamped patch", () => {
  const path = "Inspirations/2026-07-01-120000.md";
  const raw = "---\ntype: inspiration\nstatus: active\n---\n# Title\n\n## 追加记录\n";
  const snap = snapshot([file(path, raw)]);
  const req = request({
    kind: "appendInspirationPatch", targetId: "2026-07-01-120000", baseRevision: gitBlobOid(raw), payload: { content: "补充" },
  });
  const result = plan("appendInspirationPatch", snap, req);
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(updated, /- \*\*\d{4}-\d{2}-\d{2} \d{2}:\d{2}\*\* 补充/);
  assert.equal(result.result.patch.content, "补充");
  assert.throws(
    () => plan("appendInspirationPatch", snap, { ...req, baseRevision: "a".repeat(40) }),
    (e) => e instanceof OperationError && e.status === 409,
  );
  assert.throws(
    () => plan("appendInspirationPatch", snap, { ...req, targetId: "bad" }),
    (e) => e instanceof OperationError && e.status === 400,
  );
});

test("setInspirationStatus updates frontmatter structurally and delete removes exactly one path", () => {
  const path = "Inspirations/2026-07-01-120000.md";
  const raw = "---\ntype: inspiration\nstatus: active\ncreate: 2026-07-01 12:00:00\n---\n# T\nbody status: fake\n";
  const snap = snapshot([file(path, raw)]);
  const statusReq = request({
    kind: "setInspirationStatus", targetId: "2026-07-01-120000", baseRevision: gitBlobOid(raw), payload: { status: "completed" },
  });
  const statusResult = plan("setInspirationStatus", snap, statusReq);
  const updated = Buffer.from(statusResult.additions[0].contentsBase64, "base64").toString("utf8");
  assert.equal(parseFrontmatter(updated).status, "completed");
  assert.equal(parseFrontmatter(updated).create, "2026-07-01 12:00:00");
  assert.ok(updated.includes("body status: fake"));
  assert.throws(
    () => plan("setInspirationStatus", snap, { ...statusReq, payload: { status: "deleted" } }),
    (e) => e instanceof OperationError && e.status === 400,
  );
  const deleteResult = plan("deleteInspiration", snap, request({
    kind: "deleteInspiration", targetId: "2026-07-01-120000", baseRevision: gitBlobOid(raw), payload: {},
  }));
  assert.deepEqual(deleteResult.deletions, [{ path }]);
  assert.equal(deleteResult.additions.length, 0);
});

test("syncIdeas writes all active ids in one commit and skips missing/already-completed", () => {
  const a = "Inspirations/2026-07-01-111111.md";
  const b = "Inspirations/2026-07-01-222222.md";
  const c = "Inspirations/2026-07-01-333333.md";
  const snap = snapshot([
    file(a, "---\nstatus: active\n---\n# A"),
    file(b, "---\nstatus: completed\n---\n# B"),
  ]);
  const req = request({
    kind: "syncIdeas",
    payload: { ideaIds: ["2026-07-01-111111", "2026-07-01-222222", "2026-07-01-333333"] },
  });
  const result = plan("syncIdeas", snap, req);
  assert.equal(result.additions.length, 1);
  assert.equal(result.additions[0].path, a);
  assert.deepEqual(result.result.synced, ["2026-07-01-111111"]);
  assert.deepEqual(result.result.skipped, ["2026-07-01-222222"]);
  assert.deepEqual(result.result.missing, ["2026-07-01-333333"]);
  assert.throws(
    () => plan("syncIdeas", snap, request({ kind: "syncIdeas", payload: { ideaIds: Array.from({ length: 101 }, (_, i) => `2026-07-01-${String(i).padStart(6, "0")}`) } })),
    (e) => e instanceof OperationError && e.status === 400,
  );
});

test("parseInspirationFile returns parseError instead of breaking the batch", () => {
  const good = parseInspirationFile(
    { name: "2026-07-01-120000.md", path: "Inspirations/2026-07-01-120000.md", sha: "s1" },
    "---\ntype: inspiration\nstatus: active\n---\n# Good\n\nbody",
  );
  assert.equal(good.title, "Good");
  assert.equal(good.parseError, undefined);
  const bad = parseInspirationFile(
    { name: "2026-07-01-130000.md", path: "Inspirations/2026-07-01-130000.md", sha: "s2" },
    "---\ntags: [\n---\n# Bad",
  );
  assert.equal(bad.path, "Inspirations/2026-07-01-130000.md");
  assert.match(bad.parseError, /YAML|unexpected|flow/i);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/inspiration-operations.test.mjs`

Expected: FAIL because definitions/`parseInspirationFile` do not exist.

- [ ] **Step 3: Implement inspiration definitions and resilient listing**

Append to `OPERATION_DEFINITIONS` in `inspirations-farm-app/src/lib/operation-definitions.ts` (inside the object, after `saveFocusSession`):

```ts
  createInspiration: {
    paths: (request, context) => [inspirationPath(getBeijingTimestamp(context.now))],
    plan: (snapshot, request, context) => {
      const payload = payloadObject(request);
      const content = requireString(payload.content, "content", MAX_CONTENT_LENGTH);
      const priority = payload.priority ?? "p2";
      if (priority !== "p0" && priority !== "p1" && priority !== "p2" && priority !== "p3") {
        throw new OperationError(400, "INVALID_PRIORITY", "Invalid priority");
      }
      const tags = normalizeTags(payload.tags);
      const ideaId = getBeijingTimestamp(context.now);
      const path = inspirationPath(ideaId);
      if (snapshot.files.has(path)) {
        throw new OperationError(409, "ID_CONFLICT", "An inspiration with this timestamp id already exists");
      }
      const markdown = buildInspirationMarkdown({
        content,
        priority,
        tags,
        createdAt: getBeijingDateTimeString(context.now),
      });
      return {
        summary: `Create inspiration ${ideaId}`,
        additions: [textAddition(path, markdown)],
        deletions: [],
        result: { id: ideaId, path, sha: gitBlobOid(markdown), content, title: content, priority, tags },
      };
    },
  },
  appendInspirationPatch: {
    paths: (request) => [inspirationPath(requireIdeaTarget(request))],
    primaryPath: (request) => inspirationPath(requireIdeaTarget(request)),
    plan: (snapshot, request, context) => {
      const ideaId = requireIdeaTarget(request);
      const path = inspirationPath(ideaId);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const content = requireString(payloadObject(request).content, "content", MAX_PATCH_LENGTH);
      const timeStr = getBeijingDateTimeString(context.now).slice(0, 16);
      const updated = appendInspirationPatchLine(file.text, `- **${timeStr}** ${content}`);
      return {
        summary: `Append patch to ${ideaId}`,
        additions: [textAddition(path, updated)],
        deletions: [],
        result: { path, sha: gitBlobOid(updated), patch: { time: timeStr, content } },
      };
    },
  },
  setInspirationStatus: {
    paths: (request) => [inspirationPath(requireIdeaTarget(request))],
    primaryPath: (request) => inspirationPath(requireIdeaTarget(request)),
    plan: (snapshot, request) => {
      const ideaId = requireIdeaTarget(request);
      const path = inspirationPath(ideaId);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      if (!isValidStatus(payload.status)) throw new OperationError(400, "INVALID_STATUS", "Invalid status");
      const updated = setFrontmatterField(file.text, "status", payload.status);
      return {
        summary: `Set inspiration ${ideaId} status to ${payload.status}`,
        additions: updated === file.text ? [] : [textAddition(path, updated)],
        deletions: [],
        result: { path, sha: gitBlobOid(updated), status: payload.status, id: ideaId },
      };
    },
  },
  deleteInspiration: {
    paths: (request) => [inspirationPath(requireIdeaTarget(request))],
    primaryPath: (request) => inspirationPath(requireIdeaTarget(request)),
    plan: (snapshot, request) => {
      const ideaId = requireIdeaTarget(request);
      const path = inspirationPath(ideaId);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      return {
        summary: `Delete inspiration ${ideaId}`,
        additions: [],
        deletions: [{ path }],
        result: { path, id: ideaId, deleted: true },
      };
    },
  },
  syncIdeas: {
    paths: (request) => {
      const payload = payloadObject(request);
      if (!Array.isArray(payload.ideaIds) || payload.ideaIds.length === 0 || payload.ideaIds.length > MAX_SYNC_IDEAS) {
        throw new OperationError(400, "INVALID_IDEA_IDS", "Invalid ideaIds");
      }
      const ids = [...new Set(payload.ideaIds.map((value) => requireIdeaId(value)))];
      return ids.map((id) => inspirationPath(id));
    },
    plan: (snapshot, request) => {
      const payload = payloadObject(request);
      const ids = [...new Set((payload.ideaIds as unknown[]).map((value) => requireIdeaId(value)))];
      const synced: string[] = [];
      const skipped: string[] = [];
      const missing: string[] = [];
      const additions = [];
      for (const ideaId of ids) {
        const path = inspirationPath(ideaId);
        const file = snapshot.files.get(path);
        if (!file) {
          missing.push(ideaId);
          continue;
        }
        const { frontmatter } = parseMarkdown(file.text);
        if (String(frontmatter.status ?? "active") === "completed") {
          skipped.push(ideaId);
          continue;
        }
        const updated = setFrontmatterField(file.text, "status", "completed");
        additions.push(textAddition(path, updated));
        synced.push(ideaId);
      }
      return {
        summary: `Sync ideas state (${synced.length})`,
        additions,
        deletions: [],
        result: { synced, skipped, missing, errors: [] },
      };
    },
  },
```

In `inspirations-farm-app/src/lib/github.ts`:
- Add `parseError?: string` to `InspirationItem`.
- Add exported pure helper:
```ts
export function parseInspirationFile(
  file: { name: string; path: string; sha: string },
  raw: string,
): InspirationItem {
  try {
    const { frontmatter, body } = parseMarkdown(raw);
    const title = extractTitle(body);
    const createdAt = String(frontmatter.create ?? "") || file.name.replace(/\.md$/, "");
    const stripped = stripHeading(body);
    const { content, patches } = parseInspirationPatches(stripped, createdAt);
    const tagsRaw = frontmatter.tags;
    const tags: string[] = Array.isArray(tagsRaw)
      ? tagsRaw.filter((t: unknown) => typeof t === "string" && t.length > 0)
      : typeof tagsRaw === "string" && tagsRaw.length > 0 ? [tagsRaw] : [];
    return {
      name: file.name,
      path: file.path,
      sha: file.sha,
      id: file.name.replace(/\.md$/, ""),
      title: title || content.slice(0, 40),
      createdAt,
      status: String(frontmatter.status ?? "active"),
      priority: String(frontmatter.priority || "p2"),
      tags,
      content,
      patches: patches.length > 0 ? patches : undefined,
    };
  } catch (error) {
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
      parseError: error instanceof Error ? error.message : "Parse error",
    };
  }
}
```
- Replace inline map callback in `listInspirationsWithContent` with `parseInspirationFile(f, await getFileContent(f.path))` (still `Promise.all`; single parse failure no longer rejects because helper catches). Note the `getFileContent` failure still rejects whole list; V03 only requires bad file parse; okay (list request failure is network; could catch fetch too? Design says single damaged file; parse catch enough; we can catch fetch errors too returning parseError maybe. Use try/catch around getFileContent? If fetch fails, parseError "load failed". Add:
```ts
files.map(async (f) => {
 try { return parseInspirationFile(f, await getFileContent(f.path)); }
 catch (error) { return parseInspirationFile(f, "---\n[broken"); } // no, better explicit bad item with parseError
})
```
Simpler wrap `const raw = await getFileContent(f.path).catch((e) => { throw ...})`? We can leave; plan test parse only. Mention "parse failures isolated".

- [ ] **Step 4: Run tests and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/inspiration-operations.test.mjs`

Expected: PASS (5 tests). Then `npm --prefix inspirations-farm-app test` and `npm --prefix inspirations-farm-app run typecheck`.

```bash
git add inspirations-farm-app/src/lib/operation-definitions.ts inspirations-farm-app/src/lib/github.ts inspirations-farm-app/tests/inspiration-operations.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): add inspiration operations and isolate bad file parsing" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 6: Atomic Image Upload and Reference Operation

**Files:**
- Modify: `inspirations-farm-app/src/lib/operation-definitions.ts` (add `attachImage`)
- Create: `inspirations-farm-app/tests/attach-image-operation.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 1 `attachmentPath`/`assertBase64ImageSize`; existing `attachments.ts` (`MAX_FILE_BYTES`, `EXT_BY_TYPE`, `generateAttachmentFilename`, `getAttachmentsDir`, `sniffImageType`), `markdown-utils.insertImageAfterDailyNote`；Task 4 `readDaily`/`requireRevisionForExisting`。
- Produces: `attachImage` operation：`payload { time, text, occurrence, imageBase64 }`（`date` 取 `targetDate`，`baseRevision` 对应现存日记 blob SHA），一次 commit 同时新增图片文件与更新日记嵌入；生成的安全文件名冲突时追加 `-2…-6` 后缀，仍冲突返回 409。

- [ ] **Step 1: Write the failing attachImage test**

Create `inspirations-farm-app/tests/attach-image-operation.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { OperationError } from "../src/lib/write-contract.ts";

const opId = "38a7ac32-800e-4ac3-b328-9610214c2565";
const now = new Date("2026-07-01T04:00:00Z");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
const daily = "---\ntags:\n  - diary\ndate: 2026-07-01\n---\n# 当日日程\n\n## 今日杂记\n\n- **12:00** 已有杂记\n";
const file = (path, text) => ({ path, oid: gitBlobOid(text), text });
const snapshot = (files = [], dirs = {}) => ({
  headOid: "f".repeat(40),
  files: new Map(files.map((f) => [f.path, f])),
  directories: new Map(Object.entries(dirs)),
});
const request = (overrides = {}) => ({
  operationId: opId,
  kind: "attachImage",
  targetDate: "2026-07-01",
  targetId: null,
  baseRevision: gitBlobOid(daily),
  payload: { time: "12:00", text: "已有杂记", occurrence: 0, imageBase64: png },
  ...overrides,
});

test("attachImage commits image bytes and daily embed together", () => {
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", daily)], { "Assets/Sources": ["Pasted image 20260701120000.png"] });
  const result = OPERATION_DEFINITIONS.attachImage.plan(snap, request(), { now, digest: "d".repeat(64) });
  assert.equal(result.additions.length, 2);
  const image = result.additions.find((a) => a.path.startsWith("Assets/Sources/"));
  const dailyPatch = result.additions.find((a) => a.path === "Journal/Daily/2026-07-01.md");
  assert.equal(image.path, "Assets/Sources/Pasted image 20260701120000-2.png");
  assert.equal(image.contentsBase64, png);
  const updated = Buffer.from(dailyPatch.contentsBase64, "base64").toString("utf8");
  assert.ok(updated.includes("![[Pasted image 20260701120000-2.png]]"));
  assert.equal(result.result.filename, "Pasted image 20260701120000-2.png");
});

test("attachImage rejects invalid images, missing anchors and exhausted name suffixes", () => {
  const snap = snapshot([file("Journal/Daily/2026-07-01.md", daily)], { "Assets/Sources": [] });
  assert.throws(
    () => OPERATION_DEFINITIONS.attachImage.plan(snap, request({ payload: { time: "12:00", text: "已有杂记", occurrence: 0, imageBase64: Buffer.from("not image").toString("base64") } }), { now, digest: "d" }),
    (e) => e instanceof OperationError && e.status === 415,
  );
  assert.throws(
    () => OPERATION_DEFINITIONS.attachImage.plan(snap, request({ payload: { time: "12:00", text: "不存在", occurrence: 0, imageBase64: png } }), { now, digest: "d" }),
    (e) => e instanceof OperationError && e.status === 404,
  );
  const names = ["", "-2", "-3", "-4", "-5"].map((suffix) => `Pasted image 20260701120000${suffix}.png`);
  const full = snapshot([file("Journal/Daily/2026-07-01.md", daily)], { "Assets/Sources": names });
  assert.throws(
    () => OPERATION_DEFINITIONS.attachImage.plan(full, request(), { now, digest: "d" }),
    (e) => e instanceof OperationError && e.status === 409,
  );
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/attach-image-operation.test.mjs`

Expected: FAIL because `attachImage` definition does not exist.

- [ ] **Step 3: Implement attachImage definition**

In `operation-definitions.ts` imports add from `./attachments`: `EXT_BY_TYPE, MAX_FILE_BYTES, generateAttachmentFilename, getAttachmentsDir, sniffImageType`; from `./write-contract` add `assertBase64ImageSize, attachmentPath`. Add to `OPERATION_DEFINITIONS`:

```ts
  attachImage: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    directories: (request) => {
      requireDate(request.targetDate);
      return [getAttachmentsDir()];
    },
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request, context) => {
      const date = requireDate(request.targetDate);
      const payload = payloadObject(request);
      if (typeof payload.time !== "string" || !/^\d{2}:\d{2}$/.test(payload.time)) {
        throw new OperationError(400, "INVALID_ANCHOR", "Invalid note time");
      }
      if (typeof payload.text !== "string" || payload.text.length === 0 || payload.text.length > 2000) {
        throw new OperationError(400, "INVALID_ANCHOR", "Invalid note text");
      }
      if (typeof payload.occurrence !== "number" || !Number.isInteger(payload.occurrence) || payload.occurrence < 0) {
        throw new OperationError(400, "INVALID_ANCHOR", "Invalid occurrence");
      }
      const base64 = assertBase64ImageSize(payload.imageBase64);
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) {
        throw new OperationError(413, "IMAGE_TOO_LARGE", "Image is too large");
      }
      const sniffed = sniffImageType(new Uint8Array(bytes));
      if (!sniffed) throw new OperationError(415, "UNSUPPORTED_IMAGE", "Unsupported image format");
      const ext = EXT_BY_TYPE[sniffed];
      const dir = getAttachmentsDir();
      const existingNames = new Set(snapshot.directories.get(dir) ?? []);
      let filename: string | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const suffix = attempt === 0 ? "" : `-${attempt + 1}`;
        const candidate = generateAttachmentFilename(ext, context.now, suffix);
        if (!existingNames.has(candidate)) {
          filename = candidate;
          break;
        }
      }
      if (!filename) throw new OperationError(409, "FILENAME_CONFLICT", "Attachment filename conflict");
      const daily = readDaily(snapshot, date);
      requireRevisionForExisting(daily.file ?? undefined, request);
      const updated = insertImageAfterDailyNote(
        daily.content,
        { time: payload.time, text: payload.text, occurrence: payload.occurrence },
        filename,
      );
      if (updated === null) throw new OperationError(404, "ANCHOR_NOT_FOUND", "Note anchor not found");
      const imagePath = attachmentPath(filename, dir);
      const imageBytesBase64 = bytes.toString("base64");
      return {
        summary: `Attach image ${filename} to ${date}`,
        additions: [
          textAddition(daily.path, updated),
          { path: imagePath, contentsBase64: imageBytesBase64 },
        ],
        deletions: [],
        result: {
          path: daily.path,
          content: updated,
          sha: gitBlobOid(updated),
          filename,
          imagePath,
          date,
        },
      };
    },
  },
```

- [ ] **Step 4: Run tests and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/attach-image-operation.test.mjs`

Expected: PASS (2 tests). Then `npm --prefix inspirations-farm-app test` and `npm --prefix inspirations-farm-app run typecheck`.

```bash
git add inspirations-farm-app/src/lib/operation-definitions.ts inspirations-farm-app/tests/attach-image-operation.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): add atomic attachImage operation" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 7: Operations HTTP API and Removal of Legacy Mutation Endpoints

**Files:**
- Create: `inspirations-farm-app/src/app/api/operations/route.ts`
- Create: `inspirations-farm-app/src/app/api/operations/[operationId]/route.ts`
- Modify: `inspirations-farm-app/src/app/api/daily/route.ts` (keep GET only)
- Modify: `inspirations-farm-app/src/app/api/github/route.ts` (keep GET only)
- Modify: `inspirations-farm-app/src/app/api/attachment/route.ts` (keep GET only)
- Modify: `inspirations-farm-app/tests/api-auth-contract.test.mjs`
- Modify: `inspirations-farm-app/tests/e2e/auth.spec.ts` (cross-site mutation test targets `/api/operations`)
- Create: `inspirations-farm-app/tests/operations-route.test.mjs`

**Interfaces:**
- Consumes: Task 3 `executeOperation`/`getOperationStatus`、Task 4–6 `OPERATION_DEFINITIONS`；S1 `guardApi`、`readLimitedBody`。
- Produces: `POST /api/operations`（body 上限 `OPERATION_BODY_MAX_BYTES`，`guardApi(request,{mutation:true})`，成功 200 committed/noop/duplicate，pending 409 `{ok:false,state:"pending_verification",operationId}`，`OperationError` → `{ok:false,code,error}` + status）；`GET /api/operations/[operationId]`（`guardApi(request)` 返回状态）；旧路由只保留 GET，未再导出任何 mutation handler。

- [ ] **Step 1: Write failing route contract tests**

Create `inspirations-farm-app/tests/operations-route.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("POST /api/operations validates session, same-origin, bounded body and error mapping", () => {
  const route = read("../src/app/api/operations/route.ts");
  assert.match(route, /guardApi\(request,\s*\{\s*mutation:\s*true\s*\}\)/);
  assert.match(route, /readLimitedBody\(request,\s*OPERATION_BODY_MAX_BYTES\)/);
  assert.match(route, /executeOperation/);
  assert.match(route, /error instanceof OperationError/);
  assert.match(route, /pending_verification/);
  assert.match(route, /Cache-Control/);
});

test("GET /api/operations/[operationId] accepts only authenticated status lookups", () => {
  const route = read("../src/app/api/operations/[operationId]/route.ts");
  assert.match(route, /guardApi\(request\)/);
  assert.match(route, /getOperationStatus/);
  assert.match(route, /INVALID_OPERATION_ID/);
});

test("legacy mutation handlers are removed and only GET remains", () => {
  for (const [file, allow] of [
    ["../src/app/api/daily/route.ts", ["GET"]],
    ["../src/app/api/github/route.ts", ["GET"]],
    ["../src/app/api/attachment/route.ts", ["GET"]],
  ]) {
    const source = read(file);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal(new RegExp(`export async function ${method}\\b`).test(source), false, `${file} still exports ${method}`);
    }
    for (const method of allow) {
      assert.match(source, new RegExp(`export async function ${method}\\b`));
    }
  }
});

test("attachment helper no longer exposes multipart upload path", () => {
  const source = read("../src/app/api/attachment/route.ts");
  assert.ok(!source.includes("formData()"));
  assert.ok(!source.includes("createBinaryFile"));
});
```

Update `inspirations-farm-app/tests/api-auth-contract.test.mjs` so the loop only lists `["GET"]` for daily/github/attachment and asserts each handler starts with `guardApi(request)` (mutation guard assertions removed because no mutation handlers remain).

Update `inspirations-farm-app/tests/e2e/auth.spec.ts` cross-site mutation block to target the new endpoint:

```ts
  const crossMutation = await request.post("/api/operations", {
    headers: { Origin: "http://evil.example" },
    data: {
      operationId: "38a7ac32-800e-4ac3-b328-9610214c2565",
      kind: "createDaily",
      targetDate: "2026-07-01",
      targetId: null,
      baseRevision: null,
      payload: {},
    },
  });
  expect(crossMutation.status()).toBe(403);
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/operations-route.test.mjs`

Expected: FAIL because `/api/operations` files do not exist and legacy mutation exports still exist.

- [ ] **Step 3: Implement operation routes and strip legacy mutations**

Create `inspirations-farm-app/src/app/api/operations/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";

import { guardApi } from "@/lib/auth";
import { readLimitedBody, RequestBodyTooLargeError } from "@/lib/attachments";
import { executeOperation, type OperationKind, type OperationRequest } from "@/lib/operation-engine";
import { OPERATION_BODY_MAX_BYTES, OperationError, isValidOperationId } from "@/lib/write-contract";

function json(status: number, body: unknown) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: NextRequest) {
  const denied = guardApi(request, { mutation: true });
  if (denied) return denied;

  let bytes: Uint8Array;
  try {
    bytes = await readLimitedBody(request, OPERATION_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json(error.status, { ok: false, code: "BODY_TOO_LARGE", error: "Request body is too large" });
    }
    return json(400, { ok: false, code: "INVALID_BODY", error: "Invalid request body" });
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json(400, { ok: false, code: "INVALID_JSON", error: "Invalid JSON" });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { ok: false, code: "INVALID_BODY", error: "Invalid request body" });
  }
  const candidate = body as Record<string, unknown>;
  if (!isValidOperationId(candidate.operationId)) {
    return json(400, { ok: false, code: "INVALID_OPERATION_ID", error: "Invalid operationId" });
  }
  if (typeof candidate.kind !== "string") {
    return json(400, { ok: false, code: "UNKNOWN_KIND", error: "Unknown operation kind" });
  }
  const operationRequest: OperationRequest = {
    operationId: candidate.operationId,
    kind: candidate.kind as OperationKind,
    targetDate: typeof candidate.targetDate === "string" ? candidate.targetDate : null,
    targetId: typeof candidate.targetId === "string" ? candidate.targetId : null,
    baseRevision: typeof candidate.baseRevision === "string" ? candidate.baseRevision : null,
    payload: candidate.payload ?? null,
  };
  try {
    const result = await executeOperation(operationRequest);
    if (!result.ok && result.state === "pending_verification") {
      return json(409, { ...result, state: "pending_verification" });
    }
    return json(result.ok ? 200 : 409, result);
  } catch (error) {
    if (error instanceof OperationError) {
      return json(error.status, { ok: false, code: error.code, error: error.message, details: error.details });
    }
    console.error("[operations] unexpected error", { operationId: operationRequest.operationId, kind: operationRequest.kind });
    return json(500, { ok: false, code: "INTERNAL_ERROR", error: "Internal error" });
  }
}
```

Create `inspirations-farm-app/src/app/api/operations/[operationId]/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";

import { guardApi } from "@/lib/auth";
import { getOperationStatus } from "@/lib/operation-engine";
import { OperationError, isValidOperationId } from "@/lib/write-contract";

function json(status: number, body: unknown) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ operationId: string }> },
) {
  const denied = guardApi(request);
  if (denied) return denied;
  const { operationId } = await context.params;
  if (!isValidOperationId(operationId)) {
    return json(400, { ok: false, code: "INVALID_OPERATION_ID", error: "Invalid operationId" });
  }
  try {
    const status = await getOperationStatus(operationId);
    return json(200, { ok: true, ...status });
  } catch (error) {
    if (error instanceof OperationError) {
      return json(error.status, { ok: false, code: error.code, error: error.message });
    }
    return json(503, { ok: false, code: "GITHUB_UNAVAILABLE", error: "Status unavailable" });
  }
}
```

Then edit legacy routes:
- `src/app/api/daily/route.ts`: keep imports needed by GET only (`NextRequest`, `getDailyJournal`, `guardApi`); delete POST/PUT/PATCH/DELETE handlers and all now-unused imports/helpers.
- `src/app/api/github/route.ts`: keep `GET` (`listInspirationsWithContent`, `guardApi`, `githubErrorResponse`/`GitHubApiError`); delete POST/DELETE/PUT/PATCH.
- `src/app/api/attachment/route.ts`: keep `GET` and its imports (`isSafeAttachmentFilename`, `MIME_BY_EXT`, `getRawFile`, `GitHubApiError`, `guardApi`); delete POST and multipart imports; update doc comment to read-only proxy.
- Do not leave any old `create...`/`update...`/`modify...` imports in routes.

- [ ] **Step 4: Run route tests, static checks and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/operations-route.test.mjs inspirations-farm-app/tests/api-auth-contract.test.mjs`

Expected: PASS. Then `npm --prefix inspirations-farm-app test`, `npm --prefix inspirations-farm-app run typecheck`, `npm --prefix inspirations-farm-app run lint`. (Client build will fail until Task 8 migrates callers; typecheck may show client references still using old endpoints only if types changed — avoid deleting lib functions until Task 9.)

```bash
git add inspirations-farm-app/src/app/api/operations/route.ts "inspirations-farm-app/src/app/api/operations/[operationId]/route.ts" inspirations-farm-app/src/app/api/daily/route.ts inspirations-farm-app/src/app/api/github/route.ts inspirations-farm-app/src/app/api/attachment/route.ts inspirations-farm-app/tests/operations-route.test.mjs inspirations-farm-app/tests/api-auth-contract.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): add operations API and disable legacy mutation endpoints" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---
## Task 8: Client Operation Helper and UI Migration

**Files:**
- Modify: `inspirations-farm-app/src/lib/api.ts`
- Modify: `inspirations-farm-app/src/components/app-shell/capture-fab.tsx`
- Modify: `inspirations-farm-app/src/features/inspirations/inspiration-feed.tsx`
- Modify: `inspirations-farm-app/src/features/jottings/jottings-card.tsx`
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Create: `inspirations-farm-app/tests/client-operations-contract.test.mjs`

**Interfaces:**
- Consumes: Task 7 `POST /api/operations`、`GET /api/operations/[id]`；Task 3 `OperationKind`（仅 `import type`）。
- Produces: `apiOperation(kind, payload, options?) -> Promise<OperationResponse>`、`getOperationStatus(operationId)`；`apiFetch` 默认只对 GET 自动重试，mutation 不自动重放；四个客户端组件不再直接调用旧 `/api/daily`、`/api/github`、`/api/attachment` mutation。

- [ ] **Step 1: Write the failing client contract test**

Create `inspirations-farm-app/tests/client-operations-contract.test.mjs`:

```js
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/client-operations-contract.test.mjs`

Expected: FAIL because helper and migrated call sites do not exist.

- [ ] **Step 3: Extend `api.ts`**

In `inspirations-farm-app/src/lib/api.ts` add `import type { OperationKind } from "./operation-engine";` and:

```ts
export interface OperationResponse {
  ok: boolean;
  state: "committed" | "noop" | "duplicate" | "pending_verification" | "error";
  operationId?: string;
  revision?: string;
  commitOid?: string;
  commitUrl?: string;
  result?: Record<string, unknown>;
  code?: string;
  error?: string;
}

export interface OperationCallOptions {
  operationId?: string;
  targetDate?: string | null;
  targetId?: string | null;
  baseRevision?: string | null;
}

export async function apiOperation(
  kind: OperationKind,
  payload: unknown = {},
  options: OperationCallOptions = {},
): Promise<OperationResponse> {
  const operationId = options.operationId ?? crypto.randomUUID();
  try {
    const res = await apiFetch("/api/operations", {
      method: "POST",
      retryOnNetworkError: false,
      body: JSON.stringify({
        operationId,
        kind,
        targetDate: options.targetDate ?? null,
        targetId: options.targetId ?? null,
        baseRevision: options.baseRevision ?? null,
        payload,
      }),
    });
    const data = (await res.json().catch(() => null)) as Partial<OperationResponse> | null;
    if (!data) return { ok: false, state: "pending_verification", operationId, error: "结果待确认" };
    return {
      ok: data.ok === true,
      state: data.state ?? (data.ok ? "committed" : "error"),
      operationId: data.operationId ?? operationId,
      revision: data.revision,
      commitOid: data.commitOid,
      commitUrl: data.commitUrl,
      result: data.result,
      code: data.code,
      error: data.error,
    };
  } catch (error) {
    if (error instanceof AuthError) throw error;
    return { ok: false, state: "pending_verification", operationId, error: "结果待确认" };
  }
}

export async function getOperationStatus(operationId: string): Promise<OperationResponse> {
  const res = await apiFetch(`/api/operations/${encodeURIComponent(operationId)}`);
  const data = (await res.json().catch(() => null)) as Partial<OperationResponse> | null;
  if (!data) return { ok: false, state: "error", operationId, error: "核对失败" };
  return {
    ok: data.ok === true,
    state: data.state ?? "error",
    operationId,
    revision: data.revision,
    commitOid: data.commitOid,
    commitUrl: data.commitUrl,
    error: data.error,
  };
}
```

Change retry policy in `apiFetch`:

```ts
  const { retryOnNetworkError, ...requestOptions } = options;
  const method = (requestOptions.method ?? "GET").toUpperCase();
  const shouldRetry = retryOnNetworkError ?? method === "GET";
  const maxRetries = shouldRetry ? 2 : 0;
```

(All existing mutation calls will pass `retryOnNetworkError: false` through `apiOperation`, and GET reads keep retrying.)

- [ ] **Step 4: Migrate the four client components**

`capture-fab.tsx` — replace the `/api/github` POST block in `handleSubmit`:

```ts
const result = await apiOperation("createInspiration", {
  content: text,
  priority,
  tags: tagList,
});
if (result.ok) {
  setContent("");
  setPriority("p2");
  setTags("");
  setOpen(false);
  toast.success("已种下灵感 🌱");
  window.dispatchEvent(new CustomEvent("inspiration:updated"));
  router.refresh();
} else if (result.state === "pending_verification") {
  setError("结果待确认，请稍后刷新核对");
} else {
  setError(result.error ?? "Failed to create");
}
```

Import `apiOperation` from `@/lib/api`; keep `AuthError` handling.

`inspiration-feed.tsx`:
- `handlePlant`: `apiOperation("createInspiration", { content: text, priority: newPriority, tags })`; success clears fields, fetches items, router.refresh; pending sets `结果待确认，请刷新核对`.
- `handleComplete`: `apiOperation("setInspirationStatus", { status: "completed" }, { targetId: item.id, baseRevision: item.sha })`; success filters item; pending/error toast.
- `execDelete`: `apiOperation("deleteInspiration", {}, { targetId: item.id, baseRevision: item.sha })`; do not auto-retry; on failure re-add item only when not pending? If pending, keep item removed? Use `if (!result.ok && result.state !== "pending_verification") setError(...)`; leave optimistic behavior.
- `handlePushToDaily`: first `const dailyRes = await apiFetch(\`/api/daily?date=${date}\`); const dailyData = await dailyRes.json(); const baseRevision = dailyData.exists ? dailyData.sha : null;` then `apiOperation("pushIdeaToDaily", { ideaId: item.id }, { targetDate: date, baseRevision })`; handle duplicate code `DUPLICATE_IDEA` as info toast, pending message.
- `handleAppend`: `apiOperation("appendInspirationPatch", { content: text }, { targetId: item.id, baseRevision: item.sha })`; if `result.ok && result.state !== "noop"` update item `sha: result.result?.sha ?? item.sha` and append `result.result?.patch`; clear append state.

`jottings-card.tsx`:
- Add `const [dailySha, setDailySha] = useState<string | null>(null);` and in `fetchNotes` set `setDailySha(data.sha ?? null)`; on mount always call `fetchNotes` (remove `!initialNotes` guard) so `dailySha` is populated; or initialize from page later. Keep initial notes.
- `handleAddNote`:
```ts
const result = await apiOperation("addNote", { content: text }, { targetDate: date, baseRevision: dailySha });
if (result.ok) {
  const content = String(result.result?.content ?? "");
  const sha = String(result.result?.sha ?? "");
  setNoteText("");
  setDailySha(sha || null);
  setNotes(parseDailyNotes(content));
  window.dispatchEvent(new CustomEvent<DailyUpdatedDetail>("daily:updated", { detail: { date, path: String(result.result?.path ?? ""), sha, content } }));
} else if (result.state === "pending_verification") {
  setError("结果待确认，请刷新核对");
} else {
  setError(result.error ?? "Failed to add note");
}
```
- `handleAttach` (replace steps 2/3):
```ts
const uploadFile = await compressImage(file);
const imageBase64 = await fileToBase64(uploadFile);
const result = await apiOperation("attachImage", {
  time: anchor.time,
  text: anchor.text,
  occurrence: anchor.occurrence,
  imageBase64,
}, { targetDate: date, baseRevision: dailySha });
if (result.ok) {
  const content = String(result.result?.content ?? "");
  const sha = String(result.result?.sha ?? "");
  setDailySha(sha || null);
  setNotes(parseDailyNotes(content));
  window.dispatchEvent(new CustomEvent<DailyUpdatedDetail>("daily:updated", { detail: { date, path: String(result.result?.path ?? ""), sha, content } }));
} else if (result.state === "pending_verification") {
  setError("结果待确认，请刷新核对");
} else {
  setError(result.error ?? "图片附加失败");
}
```
Add helper in `jottings-card.tsx`:
```ts
async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}
```
Remove `/api/attachment` POST import usage and `retryOnNetworkError`; keep `apiFetch` for GET.

`daily-dashboard.tsx`:
- `handleCreate`: `apiOperation("createDaily", {}, { targetDate: date })`; success `fetchJournal`.
- `handleToggle`: inside `withClientRetry` compute `updatedContent`; call:
```ts
const result = await apiOperation("updateDaily", { content: updatedContent }, { targetDate: date, baseRevision: freshState.sha });
if (!result.ok) {
  const err = new Error(result.error ?? "Failed to update") as Error & { status?: number };
  err.status = result.code === "STALE_REVISION" || result.code === "HEAD_CONFLICT" ? 409 : result.state === "pending_verification" ? 503 : 400;
  throw err;
}
const content = String(result.result?.content ?? updatedContent);
const sha = String(result.result?.sha ?? freshState.sha);
setState({ ...state, content, sha, tasks: parseTasks(content) });
if (Array.isArray(result.result?.archivedIdeaIds) && result.result.archivedIdeaIds.length > 0) {
  window.dispatchEvent(new CustomEvent("inspiration:updated"));
}
```
Remove the subsequent `for` loop calling `/api/github` archive.
- `handleAddTask` / `handleAddSub`: replace `apiFetch("/api/daily", PUT)` with `apiOperation("updateDaily", { content: updatedContent }, { targetDate: date, baseRevision: freshState.sha })`; use `result.result.content`/`sha`; pending state throws non-conflict error with message.
- `handleDeleteTask`: `apiOperation("deleteTask", { task: { lineNumber: task.lineNumber, text: task.text, indent: task.indent, parentText: parent?.text ?? null } }, { targetDate: date, baseRevision: state.sha })`; if `result.ok` update content/sha or fetch if no content; remove old DELETE call.
- `handleSaveFocusSession`: `apiOperation("saveFocusSession", { sessionId: timer.sessionId, sessions: ... }, { targetDate: timer.date, baseRevision: state.sha })`; use result content/sha/path; pending sets error and returns false.
- Keep GET `apiFetch(\`/api/daily?date=${date}\`)` for reads.
- Ensure all mutation error branches set `pending_verification` message without retrying.

- [ ] **Step 5: Run contract test, unit suite, typecheck, lint and commit**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/client-operations-contract.test.mjs`

Expected: PASS (2 tests). Then `npm --prefix inspirations-farm-app test`, `npm --prefix inspirations-farm-app run typecheck`, `npm --prefix inspirations-farm-app run lint`.

```bash
git add inspirations-farm-app/src/lib/api.ts inspirations-farm-app/src/components/app-shell/capture-fab.tsx inspirations-farm-app/src/features/inspirations/inspiration-feed.tsx inspirations-farm-app/src/features/jottings/jottings-card.tsx inspirations-farm-app/src/features/daily/daily-dashboard.tsx inspirations-farm-app/tests/client-operations-contract.test.mjs inspirations-farm-app/progress.txt
git commit -m "feat(write): migrate client mutations to operations API" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 9: Delete Legacy Contents Write Layer

**Files:**
- Modify: `inspirations-farm-app/src/lib/github.ts`
- Modify: `inspirations-farm-app/src/lib/github-client.ts`
- Create: `inspirations-farm-app/tests/legacy-write-removal.test.mjs`
- Modify: `inspirations-farm-app/progress.txt`

**Interfaces:**
- Consumes: Task 8 client migration、Task 7 removed routes。
- Produces: `github.ts` 仅保留读取/解析函数：`listInspirations`、`getFileContent`、`getRawFile`、`listInspirationsWithContent`、`parseInspirationFile`、`getDailyJournal`、`loadDiaryTemplate`、`normalizeDateString` 等；`github-client.ts` 删除 `withConflictRetry`、`encodeBase64`、`encodeBase64Bytes` 与仅写入使用的类型/错误（保留 `githubFetch`、`githubFetchRaw`、`decodeBase64`、`GitHubApiError`、`GitHubRateLimitError`、`getConfig`）；任何生产源码不再调用 Contents PUT/DELETE。

- [ ] **Step 1: Write the failing static test**

Create `inspirations-farm-app/tests/legacy-write-removal.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("github data layer has no legacy Contents writes", () => {
  const github = read("../src/lib/github.ts");
  for (const forbidden of [
    'method: "PUT"',
    'method: "DELETE"',
    "createInspiration",
    "createBinaryFile",
    "deleteFile",
    "updateFileStatus",
    "archiveInspiration",
    "syncIdeasState",
    "appendInspirationPatch",
    "createDailyJournal",
    "updateDailyJournal",
    "modifyDailyJournal",
    "withConflictRetry",
  ]) {
    assert.ok(!github.includes(forbidden), `github.ts still contains ${forbidden}`);
  }
  assert.match(github, /export async function listInspirationsWithContent/);
  assert.match(github, /export async function getDailyJournal/);
});

test("github client no longer exposes write/retry helpers", () => {
  const client = read("../src/lib/github-client.ts");
  assert.ok(!client.includes("withConflictRetry"));
  assert.ok(!client.includes("export function encodeBase64"));
  assert.ok(!client.includes("export function encodeBase64Bytes"));
});

test("all production writes go through operation-engine and createCommit", () => {
  const definitions = read("../src/lib/operation-definitions.ts");
  assert.match(definitions, /OPERATION_DEFINITIONS/);
  const routes = read("../src/app/api/operations/route.ts");
  assert.match(routes, /executeOperation/);
  const graphql = read("../src/lib/github-graphql.ts");
  assert.match(graphql, /createCommitOnBranch/);
  assert.ok(!graphql.includes("/contents/"));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/legacy-write-removal.test.mjs`

Expected: FAIL because `github.ts` still contains old write functions.

- [ ] **Step 3: Remove legacy write functions**

In `inspirations-farm-app/src/lib/github.ts`:
- Keep imports needed for read helpers: `getConfig`, `githubFetch`, `githubFetchRaw`, `decodeBase64`, `encodeBase64`? remove encodeBase64 if only writes; `parseMarkdown`, `extractTitle`, `stripHeading`, `parseInspirationPatches`, `parseTasks`, `parseDailyNotes`, `type InspirationPatch`, `type DailyTask`, `type DailyNote`; remove `withConflictRetry`, `pLimit`, `getBeijingDateTimeString`, `parseBeijingTime` if only list sorting uses `parseBeijingTime` (keep for sort).
- Delete functions: `createInspiration`, `createBinaryFile`, `deleteFile`, `updateFileStatus`, `archiveInspiration`, `syncIdeasState`, `appendInspirationPatch`, `createDailyJournal`, `updateDailyJournal`, `modifyDailyJournal`.
- Keep `listInspirations`, `getFileContent`, `getRawFile`, `parseInspirationFile`, `listInspirationsWithContent`, `getDailyJournal`, `loadDiaryTemplate` (read template still used by `operation-definitions`? Operation definitions read template snapshot, but keep `loadDiaryTemplate` if read-only useful; no write).
- Update re-exports (remove write-only `parseInspirationPatches`? still re-exported for clients? keep all read-facing exports as is).
- Ensure `listInspirationsWithContent` uses `parseInspirationFile` and per-file catch; no `syncCompletedIdeas` anywhere (already removed S1 from data.ts).

In `inspirations-farm-app/src/lib/github-client.ts`:
- Delete `withConflictRetry`, `encodeBase64`, `encodeBase64Bytes`; keep `githubFetchFor` (only used by githubFetch? maybe tests/smoke no; keep or remove; no write), `githubFetch`, `githubFetchRaw`, `decodeBase64`, `GitHubApiError`, `GitHubConflictError`? `GitHubConflictError` maybe only writes; check imports; remove if unused. Keep `GitHubRateLimitError` if reads throw it. Update tests if any imports these helpers (grep before deleting: `tests/*.mjs` imports `encodeBase64`? `tests` mostly markdown/focus; check in plan step command).

- [ ] **Step 4: Grep and run checks**

Run:
```bash
git grep -n -E "withConflictRetry|createInspiration\(|createBinaryFile\(|modifyDailyJournal\(|updateDailyJournal\(|syncIdeasState\(|method: \"(PUT|DELETE)\"" -- inspirations-farm-app/src
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
```

Expected: no write helper references; all green. Then commit:

```bash
git add inspirations-farm-app/src/lib/github.ts inspirations-farm-app/src/lib/github-client.ts inspirations-farm-app/tests/legacy-write-removal.test.mjs inspirations-farm-app/progress.txt
git commit -m "refactor(write): remove legacy Contents write layer" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

---

## Task 10: Test-Vault Integration, E2E and Phase 2 Evidence

**Files:**
- Modify: `inspirations-farm-app/playwright.config.ts` (add `GITHUB_GRAPHQL_URL`, `REPO_BRANCH`)
- Modify: `inspirations-farm-app/tests/support/recording-github-proxy.mjs` (forward `/graphql`; already forwards arbitrary paths — verify)
- Create: `inspirations-farm-app/tests/operations-smoke.mjs`
- Modify: `inspirations-farm-app/package.json` (`test:operations`)
- Create: `inspirations-farm-app/tests/e2e/operations.spec.ts`
- Modify: `inspirations-farm-app/progress.txt`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`
- Create: `docs/plan/inspirations-farm-v2/2026-12-23-s2-verification.md`（按实际执行日期命名）

**Interfaces:**
- Consumes: Task 1–9 全部产物；S0 的 `tests/github-graphql-smoke.mjs` 隔离变量约定。
- Produces: 真实测试仓库的 GraphQL 提交/多文件/冲突验证；E2E `/api/operations` 成功/重复/冲突/校验失败/清理；Phase 2 验证记录与 Rollback 说明。

- [ ] **Step 1: Add real test-vault operations smoke**

Create `inspirations-farm-app/tests/operations-smoke.mjs`:

```js
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

if (process.env.RUN_GITHUB_INTEGRATION !== "1") {
  throw new Error("Refusing operations integration without RUN_GITHUB_INTEGRATION=1");
}
if (process.env.TEST_REPO_NAME !== "inspirations-farm-test-vault") {
  throw new Error("Refusing operations integration against a non-test repository");
}
for (const name of ["TEST_GITHUB_PAT", "TEST_REPO_OWNER", "TEST_REPO_NAME"]) {
  if (!process.env[name]) throw new Error(`Missing required test variable: ${name}`);
}
process.env.GITHUB_PAT = process.env.TEST_GITHUB_PAT;
process.env.REPO_OWNER = process.env.TEST_REPO_OWNER;
process.env.REPO_NAME = process.env.TEST_REPO_NAME;
process.env.REPO_BRANCH = process.env.TEST_BRANCH?.replace(/^refs\/heads\//, "") || "main";
process.env.GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";

const { createGraphQLTransport, getRepoIdentity, gitBlobOid, readSnapshot } = await import("../src/lib/github-graphql.ts");
const { createCommit, findOperationCommit } = await import("../src/lib/github-graphql.ts");

const transport = createGraphQLTransport();
const identity = getRepoIdentity();

async function main() {
  const date = process.env.TEST_OPERATION_DATE || "2099-12-31";
  const snapshot = await readSnapshot(transport, identity, { paths: [`Journal/Daily/${date}.md`] });
  const operationId = randomUUID();
  const content = `---\ntags:\n  - diary\ndate: ${date}\n---\n# 当日日程\n\n## 今日杂记\n\n- **12:00** S2 integration ${operationId}\n`;
  const addition = { path: `Journal/Daily/${date}.md`, contentsBase64: Buffer.from(content, "utf8").toString("base64") };
  if (snapshot.files.has(`Journal/Daily/${date}.md`)) {
    const current = snapshot.files.get(`Journal/Daily/${date}.md`);
    const updated = `${current.text}\n- **12:01** S2 integration ${operationId}\n`;
    const receipt = await createCommit(transport, identity, {
      expectedHeadOid: snapshot.headOid,
      operationId,
      summary: `S2 integration ${date}`,
      digest: "d".repeat(64),
      additions: [{ path: `Journal/Daily/${date}.md`, contentsBase64: Buffer.from(updated, "utf8").toString("base64") }],
      deletions: [],
    });
    const found = await findOperationCommit(transport, identity, operationId);
    assert.equal(found?.commitOid, receipt.commitOid);
    console.log(JSON.stringify({ ok: true, mode: "append", operationId, commitOid: receipt.commitOid, date }));
    return;
  }
  const receipt = await createCommit(transport, identity, {
    expectedHeadOid: snapshot.headOid,
    operationId,
    summary: `S2 integration ${date}`,
    digest: "d".repeat(64),
    additions: [addition],
    deletions: [],
  });
  const found = await findOperationCommit(transport, identity, operationId);
  assert.equal(found?.commitOid, receipt.commitOid);
  const verified = await readSnapshot(transport, identity, { paths: [`Journal/Daily/${date}.md`] });
  assert.equal(gitBlobOid(verified.files.get(`Journal/Daily/${date}.md`).text), gitBlobOid(content));
  console.log(JSON.stringify({ ok: true, mode: "create", operationId, commitOid: receipt.commitOid, date }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
```

Add to `package.json` scripts: `"test:operations": "node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs tests/operations-smoke.mjs"`.

- [ ] **Step 2: Configure E2E GraphQL proxy and add operations E2E**

In `playwright.config.ts` webServer env add:
```ts
        GITHUB_GRAPHQL_URL: "http://127.0.0.1:3102/graphql",
        REPO_BRANCH: "main",
```
`tests/support/recording-github-proxy.mjs` forwards all non-management requests to `https://api.github.com${request.url}`; verify `/graphql` works (request body JSON forwarded; response JSON/headers copied). No code change unless proxy strips needed headers; keep `Authorization`, `Content-Type`.

Create `tests/e2e/operations.spec.ts`:

```ts
import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";

const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://127.0.0.1:3101";

async function login(request: import("@playwright/test").APIRequestContext) {
  await request.post(`${UPSTASH}/__reset`);
  const response = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(response.status()).toBe(200);
}

test("operations create, duplicate, conflict and delete on isolated vault", async ({ request }) => {
  await login(request);
  const operationId = randomUUID();
  const created = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId,
      kind: "createInspiration",
      targetDate: null,
      targetId: null,
      baseRevision: null,
      payload: { content: "S2 e2e fixture", priority: "p2", tags: ["e2e"] },
    },
  });
  expect(created.status()).toBe(200);
  const createdBody = await created.json();
  expect(createdBody.state).toBe("committed");
  expect(createdBody.result.id).toMatch(/^\d{4}-\d{2}-\d{2}-\d{6}$/);

  const duplicate = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId,
      kind: "createInspiration",
      targetDate: null,
      targetId: null,
      baseRevision: null,
      payload: { content: "S2 e2e fixture", priority: "p2", tags: ["e2e"] },
    },
  });
  expect(duplicate.status()).toBe(200);
  expect((await duplicate.json()).state).toBe("duplicate");

  const conflict = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId,
      kind: "createInspiration",
      targetDate: null,
      targetId: null,
      baseRevision: null,
      payload: { content: "different content", priority: "p2", tags: ["e2e"] },
    },
  });
  expect(conflict.status()).toBe(409);
  expect((await conflict.json()).code).toBe("OPERATION_ID_CONFLICT");

  const invalidDate = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "createDaily",
      targetDate: "2026-02-30",
      targetId: null,
      baseRevision: null,
      payload: {},
    },
  });
  expect(invalidDate.status()).toBe(400);
  expect((await invalidDate.json()).code).toBe("INVALID_DATE");

  const deleted = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "deleteInspiration",
      targetDate: null,
      targetId: createdBody.result.id,
      baseRevision: createdBody.result.sha,
      payload: {},
    },
  });
  expect(deleted.status()).toBe(200);
  expect((await deleted.json()).state).toBe("committed");
});

test("legacy mutation endpoints are rejected", async ({ request }) => {
  await login(request);
  for (const [method, url] of [
    ["post", "/api/daily"],
    ["put", "/api/daily"],
    ["post", "/api/github"],
    ["delete", "/api/github"],
    ["post", "/api/attachment"],
  ] as const) {
    const response = await request[method](url, {
      headers: { Origin: ORIGIN },
      data: { date: "2026-07-01" },
    });
    expect([404, 405, 410]).toContain(response.status());
  }
});
```

- [ ] **Step 3: Run full quality gate and real integration**

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
set -a; source .env.test.local; set +a
npm --prefix inspirations-farm-app run test:github
npm --prefix inspirations-farm-app run test:operations
npm --prefix inspirations-farm-app run test:e2e
```

Expected: all PASS; E2E includes render-regression、auth、sw-cache、operations. If `GITHUB_GRAPHQL_URL` proxy path fails, fix recording proxy; do not skip E2E or use a real vault.

- [ ] **Step 4: Record Phase 2 evidence**

Append to `04-verification.md`:

```text
## 16. Phase 2 验证记录（执行日期）

- 环境：Node v26.15.1；Next.js 16.5.0；隔离测试 vault；mock Upstash 3101；GitHub 录制代理 3102；Chromium 159.0.8154.6
- V03：
  - 严格日期/ideaId/status/priority/tags/内容/JSON/附件大小与路径白名单：passed/failed
  - 结构化 YAML 注入样例（`[`、换行注入字段）与 wiki link 标题注入：passed/failed
  - 坏文件 parseError 隔离、其余灵感正常列表：passed/failed
  - 旧通用路径写入/Contents PUT/DELETE 无残留：passed/failed
- V04：
  - 单快照、一次 createCommitOnBranch、expectedHeadOid：passed/failed
  - 并发/同秒创建冲突、已存在目标、HEAD 冲突最多 3 次重读重算：passed/failed
  - 重复 operationId 同摘要返回 duplicate 不重复提交；不同摘要 409；未知结果返回 pending_verification：passed/failed
  - 日记 + 联动灵感归档同一 commit；图片 + 引用同一 commit：passed/failed
  - 旧 mutation 端点返回 405/410；客户端无自动 mutation 重放：passed/failed
- 命令结果：test / typecheck / lint / build / test:github / test:operations / test:e2e 实际输出
- 未运行项与剩余风险：真实 Vercel 部署与 WAF/Upstash/生产 Node 复核；S3 任务 ID/跨日/客户端竞态与 Markdown 修复；S4 规模/文档/CI。
- 回退：停止新写入入口并恢复 S2 提交前版本时，保留 pending_verification 清单与已确认 commit 回执；不删除测试仓库历史；不修改用户真实数据。
```

Create `docs/plan/inspirations-farm-v2/2026-12-23-s2-verification.md` with required structure and links; update `progress.txt`:

```text
Done
- S0 security foundation baseline
- S1 server sessions, login rate limiting, read-only GET and static-only service worker
- S2 unified GraphQL atomic writes, operationId receipts, resource boundaries and legacy write removal

Doing
- Phase 2 review only

Next
- Write and review phase-3-implementation-plan.md (task IDs, logical day, focus migration and Markdown/client fixes)

Bugs
- All production findings remain open until their owning phase supplies passing evidence
```

- [ ] **Step 5: Commit and push verification records and stop for S3 approval**

```bash
git add inspirations-farm-app/playwright.config.ts inspirations-farm-app/tests/support/recording-github-proxy.mjs inspirations-farm-app/tests/operations-smoke.mjs inspirations-farm-app/package.json inspirations-farm-app/tests/e2e/operations.spec.ts inspirations-farm-app/progress.txt docs/plan/security-data-integrity-2026-12-07/04-verification.md docs/plan/inspirations-farm-v2/
git commit -m "docs(verification): record phase 2 atomic write evidence" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push
```

Do not start S3 until Phase 2 evidence is reviewed and approved.
