# F1｜跨日与日期绑定修复实施计划（R1）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) unless the user chooses subagent-driven. 本文件仅为计划，尚未批准执行；实施前保持工作区现状，不创建分支、不提交、不推送。

**Goal:** 修复独立复核 R1：切日请求失败时仍显示/可操作旧日任务、成功切日后旧草稿仍带入新日、SSR 取数日期与页面 viewDate 不一致、日记读取失败被当作“不存在”或旧快照、待核对操作不绑定原日期、旧日专注会话被静默隐藏，以及旧请求覆盖新快照。F1 只修这些日期归属与状态边界问题，不改首页布局、不新增功能。

**Architecture:** 服务端在单个 RSC 请求内只读取一次逻辑日，并把同一日期传给 loader 与 Workspace provider；loader 返回带 `date/status` 的 `DaySnapshot`，客户端以 `viewDate + path + sha` 校验可写快照。`DailyDashboard` 用显式 `loading/missing/ready/error` 状态替代“旧 state + loading 标志”，所有读取、写入、事件、草稿、待核对操作和专注恢复都带目标日期/快照代次，只有与当前视图及最新请求匹配的结果才能提交 UI 状态。

**Spec:** `docs/plan/inspirations-farm-v2/2026-12-24-independent-review.md` R1、`11-product-roadmap.md` F1、`12-a1-today-design.md` §3、`02-contracts.md` §1/§3。

## Baseline and Non-Goals

- 当前基线：`main@bff18eb`。保留工作区所有未提交/未跟踪文件：`personal-core/`、`docs/plan/inspirations-farm-v2/{09,10,11,12,2026-12-24-independent-review}.md` 以及用户/前一步修改的 `README.md`、`03-delivery.md`、`04-acceptance.md`、`08-b1a-import-plan.md`；不覆盖、不删除、不暂存。
- F1 范围仅为 R1：跨日切换状态、SSR 日期一致性、日记快照与 `viewDate` 绑定、读取失败编辑保护、按日期隔离任务草稿/菜单/子任务编辑态、待核对操作日期归属、旧日专注会话恢复、旧请求与新状态竞争。
- 明确不做：F2/R2 任务 ID 统一、F3/R3 快速捕获未决操作、A1 首页重构、B1a 改动、B1b/B1c/B2、C 系列、R4–R7 新功能或修复；不改生产 Hermes、不访问真实 Obsidian vault、不联网调用模型、不新增依赖/数据库/后台 API/前端页面。
- Git 分支、commit、push 等待用户另行授权；本计划阶段不执行任何 Git 写操作。

## Global Constraints

- 不读取真实 vault 或生产 `seen_jobs.json`；浏览器回归只用隔离测试仓库/合成响应；不得打印 PAT、会话、私人正文。
- 日历日期/时间统一 `Asia/Shanghai`；逻辑日边界 04:00；不把“读取失败”映射成 `missing`，不把旧日快照贴上新日期标签。
- 写入仍只走 `POST /api/operations`；`targetDate`、`baseRevision`、task locator/operationId 必须来自绑定该日期的快照与原请求；禁止自动重放 mutation。
- 草稿/待核对/专注恢复状态仅保存在当前浏览器会话内存（不新增 localStorage 明文持久化；O1 未批准）。
- 保留旧日专注记录与待核对记录，不静默 `clearFocusTimerState` 或丢弃；返回原日重新读取原日快照。
- 所有修复先建立失败测试并实际运行确认红；每个任务完成后再跑相关测试和全量门禁；具体实现遵守现有 lint/React hooks 约束（避免 render 期间写 ref、避免 effect 同步 setState）。

## R1 Baseline Reproduction（实施第一步，必须先红）

**Files:**
- Create: `inspirations-farm-app/tests/e2e/f1-cross-day.spec.ts`（先只写失败用例，不先改产品代码）
- 复用：现有 `tests/e2e/logical-day.spec.ts` 的登录/时钟/隔离 vault 模式，以及 `tests/support/mock-upstash-server.mjs`、录制代理。

**Scenario（合成数据，不读真实 vault）：**
1. 固定浏览器时钟到 `nextDay 03:59:35 +08`；登录并创建/准备 `today` 日含任务 `actual-D`（隔离测试仓库；后续用 `page.route` 提供浏览器 API 响应）。
2. 打开 `/`，确认 `actual-D` 可见；在“添加任务...”输入 `draft-for-D`但不提交。
3. 时钟前进到 `04:00` 后点击“切换到 nextDay”，用 `page.route("**/api/daily?date=nextDay", ...)` 返回 HTTP 503（带 JSON 错误体）；同时监听 `page.on("request")` 记录 `/api/operations` 请求数。
4. **当前基线预期失败：** 日期标题变为 `nextDay`，但旧任务 `actual-D` 仍出现在任务列表中，旧草稿仍可编辑/新增按钮可用，且界面没有“读取失败/重试/返回原日”状态；该断言必须在实现前真实跑出失败并记录。
5. 另一个失败用例：令新日请求返回可渲染 `actual-D+1` 快照，点击切换成功后断言 `actual-D` 不可见、`draft-for-D` 不出现在新日输入、跨日旧请求晚到不覆盖新快照；先在新测试中对当前实现断言失败。

Run: `cd inspirations-farm-app && npx playwright test tests/e2e/f1-cross-day.spec.ts -g "R1"`（按现有 env 加载 `.env.test.local`；不得打印 secret）。
Expected: FAIL（先记录实际失败输出；不可跳过红灯直接实现）。不要修改/读取真实 vault 或触发真实写操作；503 分支必须零 `/api/operations` 请求。

---

### Task 1: 服务端单一逻辑日与 DaySnapshot 契约

**Files:**
- Create: `inspirations-farm-app/src/lib/request-date.ts`
- Create: `inspirations-farm-app/src/lib/day-snapshot.ts`
- Create: `inspirations-farm-app/tests/day-snapshot.test.mjs`
- Create: `inspirations-farm-app/tests/request-date-contract.test.mjs`
- Modify: `inspirations-farm-app/src/lib/data.ts`
- Modify: `inspirations-farm-app/src/lib/dashboard-loader.ts`
- Modify: `inspirations-farm-app/src/app/(workspace)/page.tsx`
- Modify: `inspirations-farm-app/src/components/app-shell/workspace-shell.tsx`
- Modify: `inspirations-farm-app/src/components/app-shell/logical-day-provider.tsx`（仅增加 `switchToDate`/返回原日能力及挂载刷新保持）

**Interfaces:**
- Produces:
  - `getRequestLogicalDate(): string`（React `cache` 在每个服务端请求内只调用一次 `getLogicalBeijingDateString()`）
  - `DaySnapshot`: `{ date, status: "loading"|"missing"|"ready"|"error", path?, sha?, content?, tasks?, error? }`
  - `loadingDaySnapshot(date)`、`errorDaySnapshot(date, reason?)`、`snapshotFromJournal(date, journal)`、`responseToDaySnapshot(date, payload)`、`isReadySnapshotFor(snapshot, viewDate)`、`expectedDailyPath(date)`
  - `loadTodayWorkspace(date)` 返回 `{ date, daily: DaySnapshot }`
  - `useLogicalDay()` 增加 `switchToDate(date: string): void`（保持 `switchToCurrentDate` 兼容；日期格式无效时忽略或拒绝）
- Consumes: `getLogicalBeijingDateString`、`getDailyJournal`、`DailyJournal`、`DailyTask`、`parseTasks`（从 `markdown-utils` 直接导入，避免客户端引入 server 模块）。

- [ ] **Step 1: 写失败单元/契约测试**

Create `tests/day-snapshot.test.mjs`（核心断言）：

```js
import assert from "node:assert/strict";
import test from "node:test";
import {
  expectedDailyPath,
  snapshotFromJournal,
  responseToDaySnapshot,
  isReadySnapshotFor,
} from "../src/lib/day-snapshot.ts";

test("missing is distinct from read error and path/date must match", () => {
  const date = "2026-12-24";
  assert.deepEqual(snapshotFromJournal(date, { exists: false }), { date, status: "missing" });
  const ready = snapshotFromJournal(date, {
    exists: true, path: expectedDailyPath(date), sha: "a".repeat(40), content: "---\n---\n# 当日日程\n", tasks: [],
  });
  assert.equal(ready.status, "ready");
  assert.equal(isReadySnapshotFor(ready, date), true);
  const wrongPath = snapshotFromJournal(date, { exists: true, path: "Journal/Daily/2026-12-25.md", sha: "a".repeat(40), content: "x" });
  assert.equal(wrongPath.status, "error");
  assert.equal(responseToDaySnapshot(date, { ok: false, error: "503" }).status, "error");
  assert.equal(responseToDaySnapshot(date, { ok: true, exists: false }).status, "missing");
  assert.equal(responseToDaySnapshot(date, { ok: true, exists: true, path: expectedDailyPath(date), sha: "a".repeat(40), content: "---\n---\n# 当日日程\n", tasks: [] }).status, "ready");
});
```

`tests/request-date-contract.test.mjs`：
- `request-date.ts` uses `cache` and `getLogicalBeijingDateString` once;
- `page.tsx` obtains date once (`getRequestLogicalDate`) and calls `loadTodayWorkspace(date)`, passes same date/snapshot to `DailyDashboard`;
- `data.ts`/`dashboard-loader.ts`/`workspace-shell.tsx` no independent `getLogicalBeijingDateString` call outside `request-date`;
- `LogicalDayProvider` does not auto-change `viewDate` on timer/refresh; `switchToDate` exists.

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs --test tests/day-snapshot.test.mjs tests/request-date-contract.test.mjs`
Expected: FAIL（新模块/接口不存在）。

- [ ] **Step 2: 实现服务端单次日期与快照**

Create `src/lib/request-date.ts`：

```ts
import { cache } from "react";
import { getLogicalBeijingDateString } from "./beijing-time";

export const getRequestLogicalDate = cache((): string => getLogicalBeijingDateString());
```

Create `src/lib/day-snapshot.ts`：

```ts
import { parseTasks, type DailyTask } from "./markdown-utils";
import type { DailyJournal } from "./github";

export type DayStatus = "loading" | "missing" | "ready" | "error";

export interface DaySnapshot {
  date: string;
  status: DayStatus;
  path?: string;
  sha?: string;
  content?: string;
  tasks?: DailyTask[];
  error?: string;
}

export function expectedDailyPath(date: string): string {
  return `Journal/Daily/${date}.md`;
}
export function loadingDaySnapshot(date: string): DaySnapshot {
  return { date, status: "loading" };
}
export function errorDaySnapshot(date: string, error = "read-unavailable"): DaySnapshot {
  return { date, status: "error", error };
}
export function snapshotFromJournal(date: string, journal: DailyJournal): DaySnapshot {
  if (!journal.exists) return { date, status: "missing" };
  const path = expectedDailyPath(date);
  if (
    journal.path !== path ||
    typeof journal.sha !== "string" ||
    typeof journal.content !== "string" ||
    !/^[0-9a-f]{40}$/i.test(journal.sha)
  ) {
    return errorDaySnapshot(date, "snapshot-mismatch");
  }
  const content = journal.content;
  return {
    date,
    status: "ready",
    path,
    sha: journal.sha,
    content,
    tasks: journal.tasks ?? parseTasks(content),
  };
}
export function responseToDaySnapshot(date: string, payload: unknown): DaySnapshot {
  if (!payload || typeof payload !== "object") return errorDaySnapshot(date, "invalid-response");
  const data = payload as Record<string, unknown>;
  if (data.ok !== true) return errorDaySnapshot(date, "read-failed");
  if (data.exists === false) return { date, status: "missing" };
  if (data.exists !== true) return errorDaySnapshot(date, "invalid-response");
  const path = expectedDailyPath(date);
  if (
    data.path !== path ||
    typeof data.sha !== "string" || !/^[0-9a-f]{40}$/i.test(data.sha) ||
    typeof data.content !== "string"
  ) {
    return errorDaySnapshot(date, "snapshot-mismatch");
  }
  const content = data.content;
  const tasks = Array.isArray(data.tasks) ? (data.tasks as DailyTask[]) : parseTasks(content);
  return { date, status: "ready", path, sha: data.sha, content, tasks };
}
export function isReadySnapshotFor(
  snapshot: DaySnapshot | null | undefined,
  viewDate: string,
): snapshot is DaySnapshot & { status: "ready"; path: string; sha: string; content: string; tasks: DailyTask[] } {
  return Boolean(
    snapshot &&
    snapshot.status === "ready" &&
    snapshot.date === viewDate &&
    snapshot.path === expectedDailyPath(viewDate) &&
    typeof snapshot.sha === "string" &&
    typeof snapshot.content === "string" &&
    Array.isArray(snapshot.tasks),
  );
}
```

Modify:
- `data.ts`: `import { getRequestLogicalDate } from "./request-date";` `getTodos(date = getRequestLogicalDate())` calls `getDailyJournal(date)`.
- `dashboard-loader.ts`: `DailySnapshot` import; `loadTodayWorkspace(date: string = getRequestLogicalDate())` calls `getTodos(date)`, returns `{ date, daily: snapshotFromJournal(date, todos) }`; catch returns `errorDaySnapshot(date, "read-failed")` without throwing/private logs. Keep `loadJottingsWorkspace(date = getRequestLogicalDate())` using same date (no page change required yet; no SSR mismatch).
- `page.tsx`: read `const date = getRequestLogicalDate()` once; `const { daily } = await loadTodayWorkspace(date)`; render `<DailyDashboard initialSnapshot={daily} initialDate={date} />` (do not call `getLogicalBeijingDateString` again).
- `workspace-shell.tsx`: use `getRequestLogicalDate()` for `<LogicalDayProvider initialDate={...}>`.
- `logical-day-provider.tsx`: add `switchToDate(nextDate)`; validate `YYYY-MM-DD` actual calendar via local strict regex/date check (or `isLogicalDateString` pure helper in `logical-day.ts` with unit tests); keep timer/visibility/online updates only `currentLogicalDate`; never auto-switch `viewDate`; retain mount refresh (`setTimeout(refresh, 0)`).

- [ ] **Step 3: 跑 Task 1 测试并提交（待 Git 授权后）**

Run: `npm --prefix inspirations-farm-app test`、`typecheck`、`lint`、`build`；新增测试必须绿。此任务不依赖真实 vault；所有日期测试用固定字符串/注入 Date。

---

### Task 2: DailyDashboard 显式 DaySnapshot 状态机、读取失败保护与旧请求隔离

**Files:**
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Create/modify: `inspirations-farm-app/tests/client-task-ui-contract.test.mjs`（更新 snapshot 契约断言）
- Create: `inspirations-farm-app/tests/e2e/f1-cross-day.spec.ts`（R1 失败用例扩展）
- 保留不改：`src/features/jottings/*`、`capture-fab.tsx`（F3 处理快速捕获未决操作；F1 不提前实现）。

**Interfaces:**
- `DailyDashboard` props 改为 `{ initialSnapshot?: DaySnapshot; initialDate?: string }`；初始状态只在 `initialSnapshot.date === viewDate` 时采用，否则 `loadingDaySnapshot(viewDate)`。
- 内部状态：`snapshot: DaySnapshot`、`snapshotEpochRef`、`dateRef`、`previousReadyDate: string | null`；`ready = isReadySnapshotFor(snapshot, date)`；`missing = snapshot.date === date && snapshot.status === "missing"`；`loadError = snapshot.date === date && snapshot.status === "error"`；`busy = acting || pendingForDate(date)`（待核对定义见 Task 3，但 Task 2 可先把内部 pending map 留最小类型）。
- `loadDay(targetDate)` 使用 `gateRef.current.begin()` 生成 token；请求 `/api/daily?date=${encodeURIComponent(targetDate)}`；解析 `responseToDaySnapshot(targetDate, payload)`；仅当 token 最新且 `dateRef.current === targetDate` 时提交 `snapshot`；错误/网络/非 2xx 都提交 `errorDaySnapshot`，**不得**提交 `missing` 或保留旧 `state`。
- `commitSnapshot(next)` 递增 `snapshotEpochRef` 并更新 snapshot；成功 mutation/事件先 `gateRef.current.cancel()` 使更旧 GET 失效；事件 detail 日期不等于 viewDate 时忽略，不触发当前日期重载；同日期有效 detail 校验 path/date/sha/content 后直接提交 ready 快照。
- UI 分支：
  - `status === "loading"`（或 snapshot.date 不匹配）只渲染加载态，不渲染旧任务/输入框；
  - `status === "error"` 只渲染“读取失败”+“重试”+（若 `previousReadyDate` 存在）“返回 {previousReadyDate}”，无任何任务勾选/新增/删除/专注操作；不把失败当“今天是一张白纸”；
  - `status === "missing"` 仅可显示创建入口（`createDaily`）与返回/核对提示，不可显示旧任务；
  - `status === "ready"` 才渲染任务树与输入；所有 handler 首先要求 `ready` 且 `snapshot.date===date`、`snapshot.sha/content/path` 有效。
- `previousReadyDate`：在日期切换前若之前有 ready 日期 D，记录 `previousReadyDate=D`；新日期加载成功后清空或保留为最近 ready？失败面板提供“返回 {D}”调用 `switchToDate(D)`，点击后清除失败状态并重新 `loadDay(D)`，不得把失败的新日响应应用于 D。
- 旧 mutation 竞争：每个 async handler 捕获 `requestDate = date`、`requestEpoch = snapshotEpochRef.current`、`baseRevision = snapshot.sha`；响应返回时：
  - `pending_verification` 始终写入按日期记录的 pending（Task 3）；
  - committed/noop 仅在 `dateRef.current === requestDate && snapshotEpochRef.current === requestEpoch && ready && snapshot.sha === baseRevision` 时提交权威快照；若日期已切换或快照代次变化，不覆盖当前视图（可丢弃旧响应；若当前仍是同日期但已有更新快照，不覆盖新快照，必要时触发一次有代次的重新读取）；
  - 错误/冲突只写入绑定日期的状态，不把旧日错误显示到新日；旧日成功事件/写回不得触发新日重新加载。
- `publishDaily` 接受 `targetDate` 参数并校验 `targetDate===date && ready` 后才更新当前 snapshot/dispatch `daily:updated`（detail 仍含 `sourceId/date/path/sha/content`）；旧日期结果不调用当前 `publishDaily`。

- [ ] **Step 1: 先扩展失败测试（红）**
  - 在 `tests/client-task-ui-contract.test.mjs` 增加源码契约：无旧 `DailyState`/`loading` 双轨，存在 `DaySnapshot`/`responseToDaySnapshot`/`isReadySnapshotFor`，错误分支包含“重试/返回”，handler 有 `requestDate/requestEpoch` 校验。
  - 在 `tests/e2e/f1-cross-day.spec.ts` 先完成 R1 失败用例（503 后旧任务可见且零保护 + 成功切日旧草稿残留）；Run Expected FAIL。
- [ ] **Step 2: 实现状态机与渲染保护**
  - 重写 fetch/effect：挂载若 `initialSnapshot` 与 date/date/path 不匹配则 `loading`；日期变化 effect 立即 `gateRef.current.cancel()`、记录 `previousReadyDate`、提交 `loadingDaySnapshot(newDate)`、关闭旧菜单/清空 transient 状态、启动唯一 `loadDay(newDate)`；不保留旧任务 state；`retry` 新 token 重试；`daily:updated` 仅处理同日期有效 detail，忽略旧/其他日期，且使更旧 fetch 过期；不要使用 detail-less 自刷新。
  - 所有 handler（create/toggle/add/addSub/delete/focus save）改为基于 `ready` snapshot 的 `sha/content/tasks`，执行前检查 `readyForView`；不再引用 `state?.exists` 旧结构。
  - `read failure` 时 `aria`/按钮均不可写；`retry` 用合成 503→成功 E2E 断言零 `/api/operations`。
- [ ] **Step 3: 运行并验证**
  - Run `npm --prefix inspirations-farm-app test`、typecheck/lint/build；R1 E2E 失败用例转绿；断言日期切换后旧任务/旧输入消失、503 时零写请求、重试成功只见新日数据。

---
### Task 3: 按日期隔离任务草稿/菜单/子任务编辑态与待核对操作归属

**Files:**
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Modify: `inspirations-farm-app/tests/client-task-ui-contract.test.mjs`
- Modify: `inspirations-farm-app/tests/e2e/f1-cross-day.spec.ts`

**Interfaces:**
- `TaskDraft`: `{ newTask: string; taskPriority: Priority; subText: string; subtaskTarget: DailyTaskLocator | null }`；`draftsByDate: Record<string, TaskDraft>`（仅当前会话内存；不写 localStorage/localStorage明文）。
- `PendingOperationRecord`: `{ operationId: string; targetDate: string; kind: OperationKind; targetId?: string | null }`；`pendingOperations: PendingOperationRecord[]`（按 operationId 去重，按 targetDate 归属；`pendingForDate(date)` 仅匹配当前日期）。
- 日期切换时关闭瞬态菜单/确认框/删除态（`taskMenuFor`/`deleteConfirmFor`/`deletingTaskId`），清空当前显示但保留 `draftsByDate[oldDate]` 与 `pendingOperations`；切回旧日期时从 `draftsByDate` 恢复草稿；不得把旧日期草稿/子任务目标/待核对操作带入新日期。
- `handleAddTask`/`handleAddSub`/`handleToggle`/`handleDeleteTask` 从请求捕获的 `requestDate` 的 draft 和 `ready` snapshot 读取内容/locator/baseRevision；成功时只清理 `requestDate` 对应草稿/编辑态，若当前视图已不在该日期则保留旧日期草稿供返回后查看。
- 待核对展示：所有 pending 记录按 `targetDate` 标注显示（如“原日期 2026-12-24 结果待确认”），即使当前 viewDate 已切换；`handleVerifyPending(record)` 使用 `record.operationId` 调用 `getOperationStatus`，不依赖当前日期；committed 时仅当 `record.targetDate === current viewDate` 才触发该日期重新读取（通过新的 `loadDay` token；不能用 verifier 返回的旧结果覆盖当前新日快照）；旧日记录只移除 pending 记录，不碰当前 snapshot；`pending_verification`/失败保留记录并显示日期绑定提示；同日期存在 pending 时该日期写操作禁用；旧日 pending 不妨碍新日新写入。
- Focus save pending 也以 `timer.date` 作为 `targetDate`（Task 4 联调）。

- [ ] **Step 1: 写失败测试（红）**
  - `client-task-ui-contract.test.mjs` 断言存在 `draftsByDate`、`pendingOperations`、`targetDate` 归属、日期切换清理 transient 状态/保留日期草稿的源码契约；断言不把单值 `pendingOperationId` 当唯一全局状态。
  - E2E `f1-cross-day.spec.ts` 增加：
    1. **草稿隔离**：D 日输入 `draft-for-D` 不提交；切到 D+1 成功/失败均不显示该草稿；切回 D（失败按钮返回原日成功后）应恢复 `draft-for-D`，D+1 输入的新草稿不覆盖 D。
    2. **子任务/菜单**：D 日打开子任务输入/菜单后切日，新日不显示旧菜单/旧子任务目标；切换回来后重新解析目标而非用旧数组下标。
    3. **待核对归属**：拦截 POST `/api/operations` 对 D 的 addTask 返回 409 `{ok:false,state:"pending_verification",operationId}`；断言提示标注 D、D 日写操作禁用；切到 D+1 成功快照，D+1 可写而 D 的待核对提示仍在并带 D；拦截 GET `/api/operations/{id}` 返回 committed 后点击核对，断言当前 D+1 任务快照不被 D 数据覆盖；再验证重复点击不会复用/丢失原 operationId。
  - 先运行 Expected FAIL（当前实现草稿/待核对均为全局状态、无日期标注）。

- [ ] **Step 2: 实现日期归属状态与待核对流程**
  - 用 `draftsByDate`/`pendingOperations` 替换 `newTask`/`taskPriority`/`subText`/`addSubFor` 的全局耦合；读取当前日期 draft helper，更新时仅写 `requestDate` key；瞬态菜单在日期变化 effect 中清空。
  - Task 2 的 `markPending` 改为 `recordPending({operationId,targetDate,kind,targetId})`（不再只 set 一个 string）；所有 daily/task/focus handlers 在响应 pending 时传入请求日期/目标；旧日期已切换时仍记录 pending 但不改新日 UI。
  - 更新所有 render disabled：当前日期 `ready && !pendingForDate(date)` 才允许写；错误/加载/缺失/旧日 pending 状态不得让旧任务可操作；待核对 notice 对所有 pending 显示日期与核对按钮；核对结果只按 record.targetDate 处理。
  - 更新操作成功后的草稿清理：仅当 `dateRef.current === requestDate` 且对应 input 内容仍属于该次请求版本时清理；不覆盖用户在新日期已输入的草稿。
- [ ] **Step 3: 运行并验证**
  - `npm --prefix inspirations-farm-app test`、e2e 新增草稿/待核对断言通过（待核对 committed 分支需 mock status；不写真实仓库）。

---

### Task 4: 旧日专注会话恢复与跨日保存边界

**Files:**
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Modify: `inspirations-farm-app/src/features/focus/focus-timer.tsx`（仅当需要把 timer 的日期传给回调/保存绑定；不改 UI 布局）
- Modify: `inspirations-farm-app/tests/focus-tab-contract.test.mjs` / `tests/focus-migration.test.mjs`
- Modify: `inspirations-farm-app/tests/e2e/f1-cross-day.spec.ts`

**Interfaces:**
- `focusRecovery` 不再依赖单次 mount `recoveryCheckedRef` 的“首次成功才恢复”；在 `[date, snapshot.date, snapshot.status, snapshot.path, snapshot.tasks]` 变化时读取 `readFocusTimerStorage(snapshot.status==="ready" ? snapshot.tasks : undefined)`：
  - `storage.kind === "ok"` 且 `stored.date !== date || stored.path !== expectedDailyPath(date)` → 保留原 state，显示带原日期的恢复提示，不调用 `clearFocusTimerState`；
  - 与当前 `viewDate` 同日的已就绪快照才定位任务/填充 baseline；加载中/读取失败时不因为快照暂不可用而删除/清空存储；
  - `needs-resolution` 保留原始记录并提示，不静默清除。
- 日期切换不再清空 `focusSession`/`focusTimerOpen`（旧日计时器仍可继续或保存）；`focusSession.timer.date` 是该会话唯一目标日期。`handleSaveFocusSession(timer)` 使用 `timer.date`：
  - 同日期时使用当前 ready snapshot 的 `sha`；旧日期时通过只读 GET `/api/daily?date=timer.date` 取得该日快照/sha（校验 `responseToDaySnapshot` 的 ready），不拿新日期快照版本；
  - 成功/错误/待核对结果按 Task 3 的日期绑定处理；旧日保存成功不得更新当前新日 snapshot；待核对记录 `targetDate = timer.date`；
  - `handleContinueRecoveredFocus`/放弃/接管保持现有 ownership 规则；旧日恢复提示的所有按钮仍可见且不依赖当前日任务树已加载。
- `FocusTimer` 完成/中止只清理对应 `sessionId`（既有约束），F1 不新增跨日自动迁移。

- [ ] **Step 1: 写失败测试（红）**
  - 单元/契约测试：构造 D 日 v3 focus state（localStorage localStorage key `farm_focus_timer`，包含合法 `date/path/sessionId/ownerId/sessions`），推进到 D+1 后 `readFocusTimerStorage`/恢复逻辑仍保留记录（不清理），并断言旧日期保存使用 `targetDate=timer.date`、旧日 GET sha，不覆盖新日 snapshot；`focus-tab-contract` 断言 date effect 不再 `setFocusSession(null); setFocusTimerOpen(false)` 清掉旧会话。
  - E2E `f1-cross-day.spec.ts`：D 日启动/预置合成专注记录（用 `page.evaluate` 写入合法 v3 localStorage fixture，不写真实笔记）；切到 D+1（先 503 后成功）后仍显示原日期专注恢复提示/原计时器，localStorage session 未被 `clearFocusTimerState` 清除；点击“继续原日期计时”/保存时 mock `/api/operations` 为 `saveFocusSession` 并断言请求 `targetDate=D`、`baseRevision` 来自 D 日 GET，当前 D+1 显示不被覆盖。先运行 Expected FAIL（当前切日 code 清空 focusSession/open）。
- [ ] **Step 2: 实现恢复/保存边界**
  - 移除日期 effect 对 focusSession/focusTimerOpen 的清空；移除/改造 `recoveryCheckedRef` 单次门，按快照状态幂等更新 `focusRecovery`（避免循环：只有变化时 set；使用 effect deps 与当前 stored session 比较）。
  - `handleSaveFocusSession` 使用快照校验/handlers 与 Task 3 pending；旧日 GET 结果先校验 `snapshotFrom`/`responseToDaySnapshot`（只读）；错误不清理 timer。
  - 保持现有 focus owner/takeover/broadcast 逻辑；F1 不改 FocusTimer 布局或计时算法。
- [ ] **Step 3: 运行并验证**
  - 跑 focus 单测/契约与 E2E 恢复场景；确认旧日专注存储仍在、当前新日 snapshot/草稿不被旧日保存结果覆盖；无真实 vault/网络。

---

### Task 5: 真实浏览器交互回归与 F1 验证记录

**Files:**
- Create/finalize: `inspirations-farm-app/tests/e2e/f1-cross-day.spec.ts`
- Modify: `inspirations-farm-app/tests/e2e/logical-day.spec.ts`（如合并/复用 helper 时）
- Create: `docs/plan/inspirations-farm-v2/2026-12-24-f1-verification.md`（实施批准后记录真实输出；未运行项写明）
- Update (仅实施批准后且获授权时，遵守 Git 约束): `inspirations-farm-app/progress.txt` 等不作本计划阶段改动。

**Browser regression matrix（必须全部通过，合成响应/隔离环境）：**

| 用例 | 操作 | 断言 |
|---|---|---|
| R1-未点击 | 03:59:35 进入 04:00，不点击“切换” | viewDate/标题仍为 D；D 草稿仍属 D；新增写 `targetDate=D`；不出现新日任务 |
| R1-切日成功 | 点击切换，新日 GET 返回 ready 合成快照 | 旧日任务/旧草稿消失；新日任务可见；旧草稿不进入新日输入；新日写 `targetDate=D+1` |
| R1-切日 503 | 点击切换，新日 GET 返回 503 | 显示读取失败、重试、返回 D；旧任务不可见且输入/按钮禁用；零 `/api/operations` 请求；重试成功后才显示新日 |
| R1-晚到旧响应 | 旧日请求延迟后返回（或旧日 mutation 延迟返回），期间已切换并加载新日 | 新日快照不被旧日响应/旧 mutation 结果覆盖；旧日 pending 记录仍归属 D |
| R1-草稿隔离 | D 输入草稿不提交；切 D+1 成功/失败；返回 D | D 草稿只出现在 D，D+1 空；返回 D 恢复；子任务/菜单不跨日泄漏 |
| R1-待核对 | D 操作返回 409 pending，切 D+1 再核对原 ID | 提示标注 D；当前 D+1 不被覆盖；核对 committed 只刷新目标日；不自动重发/复用新 ID |
| R1-旧日专注 | D 存在 v3 focus session，切 D+1 | 不静默清除；恢复提示保留原日期；保存请求 targetDate=D，新日视图不被覆盖 |
| R2/R3 边界 | 不在本计划验证/修改 | 明确不纳入 F1 交付；不声称 R2/R3 通过 |

**Test setup rules:**
- 使用 `test.use({ serviceWorkers: "block" })` 或隔离 context（避免 SW 缓存干扰）；`page.clock.install` 固定北京时间跨日；每条测试记录 `/api/operations` 请求数、targetDate/operationId；客户端 GET `/api/daily` 可用 `page.route` 返回合成 ready/missing/503/延迟响应；初始 SSR 快照使用隔离测试 vault（合成 fixture）或测试专用 mock，不读真实 vault。
- 合成快照必须包含真实 `path=Journal/Daily/<date>.md`、40 位 sha、合法 markdown（含 `^if-<uuid>` IDs），测试在同一日/跨日使用同名任务验证错误写入零发生；不得打印私人内容/secret。

**Commands / verification:**
```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
set -a; source .env.test.local; set +a
npm --prefix inspirations-farm-app run test:e2e
```
Expected: 单元/契约全绿；`f1-cross-day.spec.ts` 全绿；原有 S3/S4 E2E（10 条）回归全绿。记录 R1 基线红灯输出、修复后的实际命令/输出、通过/失败/not-run；真实 Vercel/生产 Hermes/真机/云端恢复保持 not-run，不因 F1 宣告生产通过。

---

## Approval Checklist（等待用户批准后才开始写代码）

- [ ] 确认 F1 仅修改 `src/lib/{request-date,day-snapshot,data,dashboard-loader}.ts`、`src/app/(workspace)/page.tsx`、`src/components/app-shell/{workspace-shell,logical-day-provider}.tsx`、`src/features/daily/daily-dashboard.tsx`、必要的 focus 调用点与上述测试；不触碰 F2/F3/A1/B1/Hermes/生产 vault。
- [ ] 确认先运行 R1 红灯浏览器回归并保存输出，再按 Task 1→5 实施。
- [ ] 明确 F1 完成后只报告实际 passed/failed/not-run、文件清单和交接；Git 分支/提交/推送仍需另行确认。
