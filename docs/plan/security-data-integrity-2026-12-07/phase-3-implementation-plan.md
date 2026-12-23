# Phase 3（S3 任务持久身份、逻辑日与客户端状态）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) unless the user chooses subagent-driven. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 S2 统一 GraphQL 原子写入基础上，完成持久任务 ID、严格任务定位、逻辑日与跨日行为、专注状态迁移、Markdown/日期损坏修复、请求竞争与归档/删除客户端流程，使 V05–V07 全部可验证。

**Architecture:** 继续保持 `executeOperation` + `createCommitOnBranch` 为唯一写入边界。任务写入拆为以 `taskId` 或严格 locator 为输入的服务端操作（新增 `addTask`、`addSubtask`、`setTaskDone`，扩展 `deleteTask`、`saveFocusSession`），服务端为新建任务生成 UUID，并在同一 commit 中为被编辑的 legacy 任务补 `^if-<uuid>`。共享逻辑日控制器管理 `currentLogicalDate` 与 `viewDate`，不自动切换。Markdown 修复复用 mdast 定位与原文 splice。客户端用请求代次、带来源 ID 的事件与每卡片草稿消除旧响应/事件竞争。

**Tech Stack:** Node.js >=22.12.0; Next.js 16.5.0 App Router; React 19.2.4; TypeScript; Node test runner (`--experimental-strip-types`); Playwright 1.65.2; mdast; GitHub GraphQL `createCommitOnBranch`.

**Spec:** `docs/plan/security-data-integrity-2026-12-07/02-design.md`（§10–§13、§16–§17），`docs/plan/inspirations-farm-v2/02-contracts.md`，`04-acceptance.md` V05–V07。

## Global Constraints

- 只读写隔离仓库 `inspirations-farm-test-vault`；必须 `RUN_GITHUB_INTEGRATION=1` 且仓库名精确匹配；不读写真实 vault；不打印 `.env.test.local`、PAT、会话或私人正文。
- 所有业务写入继续经过 `executeOperation` → `createCommitOnBranch`；禁止 Contents PUT/DELETE、通用路径写入、自动 mutation 重放。
- 不删除旧 vault 历史、不改写已有任务 ID、不全库迁移旧任务。外部 rollover 样例必须保留 `^if-<uuid>` 才可实施任务 ID 写入；找不到合法样例或样例丢 ID 时停止 Task 5 并协调。
- 不部署、不改 Vercel/WAF/Upstash/生产定时任务；不新增运行时 npm 依赖。
- 每个任务先写失败测试并运行确认预期失败，再最小实现并重跑全套测试；每完成一个小任务按用户授权提交并推送。
- 日期时间统一 Asia/Shanghai（UTC+8），逻辑日边界 04:00；`viewDate` 绝不自动切换。
- taskId 格式固定为行尾 `^if-<uuid>`；旧任务只在成功在线编辑时补 ID。
- 客户端事件必须带 `sourceId/date/path/sha/content`；禁止 detail-less 自触发 refetch。

## Review Focus

1. **原有任务 ID 与定位不可信**：同名任务、外部编辑删行、重复 `^if-<uuid>`、旧 locator 缺 ID、跨日任务都必须拒绝或精确匹配，不得静默写入错误任务；外部 rollover 样例必须实际核对。对应测试：Task 2、Task 5、Task 10。
2. **04:00 跨日混用日期**：03:59 开始、04:01 恢复仍绑定旧日；到时只提示不自动切换；切换前 mutation/读取/事件使用旧 `viewDate`；旧响应不得覆盖新页面。对应测试：Task 1、Task 9、Task 10、Task 12。
3. **旧写入/重试造成数据覆盖或重复**：`setTaskDone` 设置目标值而非翻转；删任务不破坏 fenced code；旧任务补 ID 与状态修改同 commit；归档可恢复、永久删除确认且失败不消失。对应测试：Task 3、Task 5、Task 6、Task 12。
4. **Markdown/日期边界**：空白杂记、summary 边界、多反引号 code span、带括号文件名、代码块标题、`2026-02-30` 均不能破坏原文或静默进位。对应测试：Task 4。
5. **专注与客户端状态泄漏**：跨日不静默删除未保存专注；零秒不写；多标签必须显式接管；客户端草稿按卡片/日期隔离、图片 URL 切换不串图。对应测试：Task 7、Task 8、Task 9、Task 11。

---

### Pre-flight: 外部 Rollover 兼容门（必须完成再开始 Task 5）

**Files:** 无生产文件；在 `progress.txt` 记录结论。

- [ ] **Step 1: 核对 rollover 样例必须保留 block ID**

在测试仓库/本地 fixture 检查外部 rollover 脚本产出的日记格式中包含 `^if-<uuid>` 且移动/合并任务时原样保留 ID。当前仓库没有外部脚本源码，只能用样例或用户提供的输出核对；若没有样例，记录 `not-run` 并先向用户确认，不得猜测脚本行为。样例不满足时停止 Task 5 及后续任务 ID 写入，提出协调修改方案。

Expected: `progress.txt` 有 `Rollover ID sample: passed`（含样例位置）或阻断说明；阻断时不进入 Task 5。

---

### Task 1: 逻辑日纯函数、Provider 与页面日期消费

**Files:**
- Create: `inspirations-farm-app/src/lib/logical-day.ts`
- Create: `inspirations-farm-app/src/components/app-shell/logical-day-provider.tsx`
- Create: `inspirations-farm-app/src/components/app-shell/workspace-date-chip.tsx`
- Modify: `inspirations-farm-app/src/components/app-shell/workspace-shell.tsx`
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Modify: `inspirations-farm-app/src/features/jottings/jottings-card.tsx`
- Modify: `inspirations-farm-app/src/features/inspirations/inspiration-feed.tsx`
- Create: `inspirations-farm-app/tests/logical-day.test.mjs`
- Create: `inspirations-farm-app/tests/logical-day-contract.test.mjs`

**Interfaces:**
- Consumes: `beijing-time.ts` `getLogicalBeijingDateString(now?)`、`formatBeijingDate`。
- Produces: `getNextLogicalDayBoundary(now?)`、`isNewLogicalDay(viewDate, now?)`；`LogicalDayProvider({ initialDate, children })`；`useLogicalDay(): { currentLogicalDate, viewDate, newDayAvailable, switchToCurrentDate }`；`LogicalDayNotice`。

- [ ] **Step 1: 写纯函数失败测试**

Create `tests/logical-day.test.mjs`:

```js
import assert from "node:assert/strict";
import test from "node:test";
import { getNextLogicalDayBoundary, isNewLogicalDay } from "../src/lib/logical-day.ts";

test("next boundary is the next Beijing 04:00 including month/year ends", () => {
  assert.equal(getNextLogicalDayBoundary(new Date("2026-10-18T19:59:59.999Z")).toISOString(), "2026-10-18T20:00:00.000Z");
  assert.equal(getNextLogicalDayBoundary(new Date("2026-10-18T20:00:00.000Z")).toISOString(), "2026-10-19T20:00:00.000Z");
  assert.equal(getNextLogicalDayBoundary(new Date("2026-12-31T15:00:00.000Z")).toISOString(), "2026-12-31T20:00:00.000Z");
});

test("new logical day is detected but does not mutate viewDate", () => {
  assert.equal(isNewLogicalDay("2026-10-18", new Date("2026-10-18T19:59:59Z")), false);
  assert.equal(isNewLogicalDay("2026-10-18", new Date("2026-10-18T20:00:00Z")), true);
  assert.equal(isNewLogicalDay("2026-10-19", new Date("2026-10-18T20:00:00Z")), false);
});
```

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/logical-day.test.mjs`
Expected: FAIL module not found.

- [ ] **Step 2: 实现纯函数**

Create `src/lib/logical-day.ts`:

```ts
import { getLogicalBeijingDateString } from "./beijing-time";

export function getNextLogicalDayBoundary(now: Date = new Date()): Date {
  const logical = getLogicalBeijingDateString(now);
  const [year, month, day] = logical.split("-").map(Number);
  // logical day D starts at D 04:00 +08 == D-1 20:00Z; next starts at D 20:00Z.
  return new Date(Date.UTC(year, month - 1, day, 20, 0, 0, 0));
}

export function isNewLogicalDay(viewDate: string, now: Date = new Date()): boolean {
  return getLogicalBeijingDateString(now) > viewDate;
}
```

- [ ] **Step 3: 写 Provider 契约失败测试**

Create `tests/logical-day-contract.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("logical day provider recalibrates on timer/visibility/online/focus and only switches on user action", () => {
  const source = read("../src/components/app-shell/logical-day-provider.tsx");
  assert.match(source, /getNextLogicalDayBoundary/);
  assert.match(source, /visibilitychange/);
  assert.match(source, /online/);
  assert.match(source, /switchToCurrentDate/);
  assert.match(source, /setViewDate\\(currentLogicalDate\\)/);
  assert.ok(!/setViewDate\\(getLogicalBeijingDateString\\(/.test(source));
});

test("workspace shell passes server logical date and clients consume viewDate", () => {
  const shell = read("../src/components/app-shell/workspace-shell.tsx");
  assert.match(shell, /LogicalDayProvider/);
  assert.match(shell, /initialDate/);
  for (const file of ["daily/daily-dashboard.tsx", "jottings/jottings-card.tsx", "inspirations/inspiration-feed.tsx"]) {
    const source = read(`../src/features/${file}`);
    assert.match(source, /useLogicalDay/);
    assert.ok(!source.includes("getLogicalBeijingDateString()"));
  }
});
```

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/logical-day-contract.test.mjs`
Expected: FAIL provider missing.

- [ ] **Step 4: 实现 Provider、日期 chip 与壳层接入**

Create `src/components/app-shell/logical-day-provider.tsx`:

```tsx
"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { getLogicalBeijingDateString } from "@/lib/beijing-time";
import { getNextLogicalDayBoundary } from "@/lib/logical-day";

interface LogicalDayValue {
  currentLogicalDate: string;
  viewDate: string;
  newDayAvailable: boolean;
  switchToCurrentDate: () => void;
}

const LogicalDayContext = createContext<LogicalDayValue | null>(null);

export function useLogicalDay(): LogicalDayValue {
  const value = useContext(LogicalDayContext);
  if (!value) throw new Error("useLogicalDay must be used within LogicalDayProvider");
  return value;
}

export function LogicalDayProvider({ initialDate, children }: { initialDate: string; children: React.ReactNode }) {
  const [viewDate, setViewDate] = useState(initialDate);
  const [currentLogicalDate, setCurrentLogicalDate] = useState(initialDate);
  const refresh = useCallback(() => {
    setCurrentLogicalDate(getLogicalBeijingDateString());
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const now = new Date();
      const delay = Math.max(1000, getNextLogicalDayBoundary(now).getTime() - now.getTime() + 50);
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, delay);
    };
    schedule();
    window.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  const value = useMemo<LogicalDayValue>(() => ({
    currentLogicalDate,
    viewDate,
    newDayAvailable: currentLogicalDate > viewDate,
    switchToCurrentDate: () => setViewDate(currentLogicalDate),
  }), [currentLogicalDate, viewDate]);

  return <LogicalDayContext.Provider value={value}>{children}</LogicalDayContext.Provider>;
}
```

`switchToCurrentDate` 只在用户点击时调用 `setViewDate(currentLogicalDate)`；timer/visibility/online/focus 只更新 `currentLogicalDate`，不自动调用 `setViewDate`。`LogicalDayNotice` 渲染在 provider 内，仅当 `newDayAvailable` 时展示“新的一天已开始”按钮并调用 `switchToCurrentDate`。

Modify `WorkspaceShell`：

```tsx
import { LogicalDayProvider } from "./logical-day-provider";
import { WorkspaceDateChip } from "./workspace-date-chip";
// ...
const today = getLogicalBeijingDateString();
return (
  <LogicalDayProvider initialDate={today}>
    {/* header 内用 <WorkspaceDateChip /> 替代服务端 formattedDate 计算 */}
    {/* 其余结构不变；header 与 children 都在 provider 内 */}
  </LogicalDayProvider>
);
```

`WorkspaceDateChip` 使用 `useLogicalDay().viewDate` 渲染日期（`zh-CN` 格式化固定用 `T12:00:00+08:00`），并展示非当前的 viewDate 提示。

- [ ] **Step 5: 客户端组件改用 viewDate**

`DailyDashboard`、`JottingsCard`、`InspirationFeed` 删除本地 `getLogicalBeijingDateString()` 调用，改为：

```ts
const { viewDate: date, currentLogicalDate, newDayAvailable, switchToCurrentDate } = useLogicalDay();
```

所有 `fetchJournal/fetchNotes/handlePushToDaily` 的日期、事件比较、mutation `targetDate` 使用 `date`（viewDate），并在日期切换时重新加载当前日期数据。`JottingsCard`/`DailyDashboard` 可在卡片顶部渲染「新的一天已开始 · 切换到 {currentLogicalDate}」按钮，仅点击后切换。

- [ ] **Step 6: 运行测试并提交**

Run: `npm --prefix inspirations-farm-app test` → 全绿；`npm --prefix inspirations-farm-app run typecheck`、`lint`、`build` 退出 0。
Commit: `feat(s3): add shared logical day controller`.

---

### Task 2: 持久任务 ID 解析与严格 Task Locator

**Files:**
- Modify: `inspirations-farm-app/src/lib/markdown-utils.ts`
- Create: `inspirations-farm-app/tests/task-identity.test.mjs`
- Modify: `inspirations-farm-app/tests/markdown-utils.test.mjs`

**Interfaces:**
- Consumes: 现有 `parseTasks`、`parseTaskMetadata`、`computeParents`、`createTaskLocator`、`locateTask`、`setTaskFocusDurationAtLine`、`insertSubtaskLine`、`cascadeSetAtLine`、`deleteTaskSubtreeAtLine`。
- Produces: `DailyTask.taskId: string | null`；扩展 `DailyTaskLocator`（`taskId`, `indentLevel`, `occurrence`, `parentOccurrence`）；`TASK_ID_RE`、`DuplicateTaskIdError`、`assertUniqueTaskIds(tasks)`、`extractTaskId`、`appendTaskIdAtLine(content, lineIndex, taskId)`；严格 `locateTask`（无最近 fallback）。

- [ ] **Step 1: 写失败测试**

Create `tests/task-identity.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import {
  appendTaskIdAtLine,
  assertUniqueTaskIds,
  createTaskLocator,
  DuplicateTaskIdError,
  locateTask,
  parseTasks,
  setTaskFocusDurationAtLine,
} from "../src/lib/markdown-utils.ts";

const id1 = "11111111-1111-4111-8111-111111111111";
const id2 = "22222222-2222-4222-8222-222222222222";

test("block IDs are parsed out of display text and preserved on metadata edits", () => {
  const content = `- [ ] 买牛奶 ⏱️25m #p1 ^if-${id1}`;
  const [task] = parseTasks(content);
  assert.equal(task.taskId, id1);
  assert.equal(task.displayText, "买牛奶");
  assert.equal(task.priority, "p1");
  assert.equal(task.focusDuration, "25m");
  assert.equal(setTaskFocusDurationAtLine(content, 0, "30m"), `- [ ] 买牛奶 ⏱️30m #p1 ^if-${id1}`);
});

test("duplicate task IDs are rejected for writes", () => {
  const tasks = parseTasks(`- [ ] A ^if-${id1}\\n- [ ] B ^if-${id1}`);
  assert.throws(() => assertUniqueTaskIds(tasks), DuplicateTaskIdError);
});

test("legacy locator never falls back to a same-name sibling after target disappears", () => {
  const content = `- [ ] 父\\n  - [ ] 相同\\n  - [ ] 相同`;
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[2], tasks);
  const shifted = parseTasks(`- [ ] 父\\n  - [ ] 相同`);
  assert.equal(locateTask(shifted, locator), undefined);
});

test("taskId locator ignores line moves and rejects duplicates", () => {
  const content = `- [ ] A ^if-${id1}\\n- [ ] B ^if-${id2}`;
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[1], tasks);
  const moved = parseTasks(`- [ ] new\\n${content}`);
  assert.equal(locateTask(moved, locator)?.displayText, "B");
  assert.equal(locateTask(parseTasks(`- [ ] A ^if-${id1}\\n- [ ] A2 ^if-${id1}`), locator), undefined);
});

test("appendTaskIdAtLine preserves all existing task metadata", () => {
  const out = appendTaskIdAtLine("- [ ] 任务 #p1", 0, id1);
  assert.equal(out, `- [ ] 任务 #p1 ^if-${id1}`);
  assert.equal(parseTasks(out)[0].taskId, id1);
});
```

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/task-identity.test.mjs`
Expected: FAIL exports missing.

- [ ] **Step 2: 实现解析、ID 工具和严格定位**

在 `markdown-utils.ts` 增加：

```ts
export const TASK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class DuplicateTaskIdError extends Error { /* code = "DUPLICATE_TASK_ID" */ }

export interface DailyTask {
  // 现有字段...
  taskId: string | null;
}
export interface DailyTaskLocator {
  lineNumber: number;
  text: string;
  indent: string;
  indentLevel: number;
  parentText: string | null;
  parentOccurrence: number | null;
  occurrence: number;
  taskId: string | null;
}
```

`parseTaskMetadata(text)` 先剥离行尾 block ID：`const block = content.match(/\\s+\\^if-(\\S+)\\s*$/);`；仅当 `TASK_ID_RE.test(block[1])` 时设置 `taskId = block[1].toLowerCase()` 并从 content 删除；若存在 `^if-` 但非 UUID，保留在 content 供 operation 层拒绝。随后扫描 `#pN` 与 `⏱️`。`parseTasks` 写入 `taskId`；新增 `assertUniqueTaskIds(tasks)` 在重复时抛 `DuplicateTaskIdError`。

`createTaskLocator` 计算：

```ts
const norm = (task: DailyTask) => parseTaskMetadata(task.text).content;
const occurrenceOf = (tasks: DailyTask[], target: DailyTask, parentId: number | null) =>
  tasks.filter((t) => t.parentId === parentId && norm(t) === norm(target))
    .sort((a, b) => a.lineNumber - b.lineNumber)
    .findIndex((t) => t.lineNumber === target.lineNumber);
```

`parentOccurrence` 用相同方法计算父任务在祖父同级同名中的序号（根为 `null`）。`locateTask`：

```ts
if (locator.taskId) {
  const matches = tasks.filter((task) => task.taskId === locator.taskId);
  return matches.length === 1 ? matches[0] : undefined;
}
const matches = tasks.filter((task) =>
  norm(task) === norm(locator) &&
  task.indentLevel === locator.indentLevel &&
  parentMatchesStrict(tasks, task, locator) &&
  occurrenceOf(tasks, task, task.parentId) === locator.occurrence
);
return matches.length === 1 ? matches[0] : undefined;
```

删除旧的“最近行号/同名”fallback。`setTaskFocusDurationAtLine` 重新序列化时保留 `^if-${taskId}`（放在行尾、位于 duration/priority 之后）；新增 `appendTaskIdAtLine` 按同一规范补 ID。更新现有 `markdown-utils.test.mjs` 中构造 locator 的断言，使用 `createTaskLocator` 而不是手写旧字段。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test`；Expected: 全绿。Commit: `feat(s3): parse persistent task ids and strict locators`.

---
EOF
### Task 3: Cascade 围栏代码块删除、混合缩进与祖先重算

**Files:**
- Modify: `inspirations-farm-app/src/lib/cascade.ts`
- Modify: `inspirations-farm-app/src/lib/markdown-utils.ts`
- Create: `inspirations-farm-app/tests/cascade.test.mjs`
- Modify: `inspirations-farm-app/tests/markdown-utils.test.mjs`

**Interfaces:**
- Consumes: `collectCodeLines`/`parseMarkdownAst`、`calcIndent`、`DailyTask.indentLevel`、`parseTasks`。
- Produces: `collectCodeRanges(root)`（可选导出）、修复后的 `deleteTaskSubtreeAtLine`、`recomputeAncestors`、`insertSubtaskLine`（保留 parentTask.indentLevel，子行规范缩进）。

- [ ] **Step 1: 写三个复现失败测试**

Create `tests/cascade.test.mjs`:

```js
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { cascadeSetAtLine, deleteTaskSubtreeAtLine } from "../src/lib/cascade.ts";
import { insertSubtaskLine, parseTasks } from "../src/lib/markdown-utils.ts";

const fixture = (name) => readFileSync(new URL(`./fixtures/security/${name}`, import.meta.url), "utf8");

test("deleting a task removes a nested fenced code block completely", () => {
  const out = deleteTaskSubtreeAtLine(fixture("fenced-task.md"), 0);
  assert.equal(out, "- [ ] sibling");
});

test("mixed tab/space indentation inserts a subtask under the requested parent", () => {
  const content = fixture("mixed-indent.md");
  const tasks = parseTasks(content);
  const parent = tasks.find((task) => task.displayText === "parent");
  const updated = insertSubtaskLine(content, parent, "child");
  const updatedTasks = parseTasks(updated);
  const child = updatedTasks.find((task) => task.displayText === "child");
  const parentAfter = updatedTasks.find((task) => task.displayText === "parent");
  assert.equal(child.parentId, parentAfter.id);
});

test("ancestor recomputation continues upward when a parent stays unchanged", () => {
  const content = [
    "- [x] grand",
    "  - [ ] parent",
    "    - [ ] child",
  ].join("\n");
  // Toggle child done; parent should become done and grand stays done.
  // Delete child; parent becomes undone? Keep explicit cascade expectation:
  const out = cascadeSetAtLine(content, 2, true);
  const tasks = parseTasks(out);
  assert.equal(tasks[0].done, true);
  assert.equal(tasks[1].done, true);
  assert.equal(tasks[2].done, true);
});
```

Run: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --test inspirations-farm-app/tests/cascade.test.mjs`
Expected: FAIL fenced deletion leaves code lines or mixed indent child wrong.

- [ ] **Step 2: 修复 cascade 与 insertSubtaskLine**

在 `markdown-utils.ts` 导出：

```ts
export function collectCodeRanges(root: MdastRoot): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const visit = (node: AstNodeLike): void => {
    if (node.type === "code" && node.position) {
      ranges.push({ start: node.position.start.line, end: node.position.end.line });
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(root as AstNodeLike);
  return ranges;
}
```

`cascade.ts`：
- `deleteTaskSubtreeAtLine` 扫描时先建立 `codeRanges`。当 `lines[i]` 是某个 code range 的起始行且该行缩进 `> targetIndent`（或该 code 块位于嵌套任务内容中）时，把 `i` 跳到 `range.end - 1` 且 `deleteEnd = range.end`，不再让 code 内部的 0 缩进行提前结束删除。
- `recomputeAncestors` 不再因 `allDone === parentDone` 提前 `break`：更新 `changedIndent = parentIndent` 后继续向祖父级遍历；`hasDescendants === false` 的父任务保持自身状态并继续重算更上层，避免删除最后一个 child 后祖父状态失同步。
- `insertSubtaskLine` 用 `calcIndent(match[1]).level` 与 `parentTask.indentLevel` 比较，替代 `match[1].length > parentIndentLen`；插入位置扫描时跳过 code range；新任务行仍用 `"\t".repeat(parentTask.indentLevel + 1)` 统一规范缩进。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test -- tests/cascade.test.mjs tests/markdown-utils.test.mjs` → pass；再跑全套。Commit: `fix(s3): repair cascade and subtask indentation`.

---

### Task 4: Markdown 杂记/图片/标题与日期解析修复

**Files:**
- Modify: `inspirations-farm-app/src/lib/markdown-utils.ts`
- Modify: `inspirations-farm-app/src/lib/time.ts`
- Modify: `inspirations-farm-app/tests/markdown-utils.test.mjs`
- Modify: `inspirations-farm-app/tests/markdown-utils-section.test.mjs`
- Modify: `inspirations-farm-app/tests/beijing-time.test.mjs` 或 create `tests/time.test.mjs`

**Interfaces:**
- Consumes: `parseMarkdownAst`, `findHeadingLine`, `findSectionEndLine`, `collectCodeLines`。
- Produces: 修复后的 `insertIntoDailyNotesSection`、`transformWikilinkImages`、`extractTitle`、`stripHeading`、`parseBeijingTime`。

- [ ] **Step 1: 写失败回归测试**

在 `tests/time.test.mjs` 增加：

```js
import { parseBeijingTime } from "../src/lib/time.ts";
test("impossible Beijing dates do not normalize into the next month", () => {
  assert.equal(parseBeijingTime("2026-02-30 12:00:00").getTime(), 0);
  assert.equal(parseBeijingTime("2026-13-01-120000").getTime(), 0);
  assert.equal(parseBeijingTime("2026-02-28 12:00:00").toISOString(), "2026-02-28T04:00:00.000Z");
});
```

在 `tests/markdown-utils.test.mjs` / section 测试增加：

```js
test("blank note is rejected before writing undefined", () => {
  assert.throws(() => insertIntoDailyNotesSection("- **09:00** x", "10:00", "  \\n\\t"), /note/i);
});

test("missing notes section is created after summary body before next section", () => {
  const content = "# 本日总结\\n\\n总结正文第一行\\n\\n---\\n# 其它\\n";
  const out = insertIntoDailyNotesSection(content, "10:00", "新杂记");
  assert.match(out, /总结正文第一行\\n\\n## 今日杂记\\n\\n- \\*\\*10:00\\*\\* 新杂记/);
  assert.ok(out.indexOf("总结正文第一行") < out.indexOf("## 今日杂记"));
  assert.ok(out.indexOf("## 今日杂记") < out.indexOf("# 其它"));
});

test("image transform ignores arbitrary-length inline backticks and encodes parentheses", () => {
  assert.equal(
    transformWikilinkImages("``![[Pasted image (1).png]]`` ![[Pasted image (1).png]]"),
    "``![[Pasted image (1).png]]`` ![](/api/attachment?file=Pasted%20image%20%281%29.png)",
  );
  const out = transformWikilinkImages("![[a (1).png]]");
  assert.match(out, /%281%29/);
  assert.ok(!out.includes("a (1)"));
});

test("title extraction/stripping ignores fenced code headings", () => {
  const body = "```md\\n# fake\\n```\\n# real";
  assert.equal(extractTitle(body), "real");
  assert.equal(stripHeading(body), "```md\\n# fake\\n```");
});
```

Run these tests; Expected: FAIL (blank note writes undefined, summary boundary wrong, single-backtick regex, `)` unencoded, code heading hit, invalid date normalized).

- [ ] **Step 2: 实现修复**

`markdown-utils.ts`：
- `insertIntoDailyNotesSection` 在拆分/过滤后若无 `firstLine` 抛出 `RangeError("Note text is required")`；operation `addNote` 已有 `requireString` 守卫，两者均拒绝空白。
- 缺少 `## 今日杂记` 时，用 `findHeadingLine(root, "本日总结")` 找 summary，再用 `findSectionEndLine(root, summaryStartLine, { headingEnds: () => true, thematicBreakEnds: true }, lines.length + 1)` 找 summary 边界；在边界前移除尾部空行后插入 `"", "## 今日杂记", "", noteLine`，保持 summary 正文归属。
- `transformWikilinkImages` 改为行内 code span 扫描器：识别任意连续反引号 run `n`，直到匹配相同长度 run 的段落整体作为不透明文本；再对非 code 段执行 embed 正则。URL 编码使用 `encodeURIComponent(base).replace(/\\(/g, "%28").replace(/\\)/g, "%29")`，确保 `)` 不截断 Markdown destination。
- `extractTitle`/`stripHeading` 使用 mdast 顶层第一个 depth=1 `heading` 的 `position.start.line` 获取真实标题行，并只 splice 该行；代码块中的 `#` 不参与。保留原有 `body` 输入约定。
- `time.ts`：解析出 `YYYY-MM-DD` 与时间后，用 `Date.UTC(y, m-1, d)` 检查年月日回读一致、时间范围合法；不合法返回 `new Date(0)`，不进入自动进位分支。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test` → 全绿。Commit: `fix(s3): repair markdown and date parsing`.

---

### Task 5: 服务端任务 ID 操作（addTask / addSubtask / setTaskDone / deleteTask / saveFocusSession）

**Files:**
- Modify: `inspirations-farm-app/src/lib/operation-engine.ts`（OperationKind）
- Modify: `inspirations-farm-app/src/lib/operation-definitions.ts`
- Modify: `inspirations-farm-app/src/lib/write-contract.ts`（task text 限制/校验 helper）
- Modify: `inspirations-farm-app/src/lib/focus-session.ts`
- Create: `inspirations-farm-app/tests/task-operations.test.mjs`
- Modify: `inspirations-farm-app/tests/daily-operations.test.mjs`
- Modify: `inspirations-farm-app/tests/focus-features.test.mjs`

**Interfaces:**
- Consumes: Task 2 的 `DailyTask.taskId`/严格 `locateTask`/`assertUniqueTaskIds`/`appendTaskIdAtLine`；`cascadeSetAtLine`、`deleteTaskSubtreeAtLine`、`insertSubtaskLine`、`insertIntoDailySection`、`applyFocusSessionDurations`；`randomUUID` from `node:crypto`。
- Produces: operation kinds `addTask`、`addSubtask`、`setTaskDone`；payload 形状：
  - `addTask`: `{ text: string, priority?: "p0"|"p1"|"p2"|"p3" }` → result `{ path, content, sha, date, taskId }`。
  - `addSubtask`: `{ parent: DailyTaskLocator, text: string }` → result 含 `parentTaskId`, `taskId`。
  - `setTaskDone`: `{ task: DailyTaskLocator, done: boolean }` → result `{ path, content, sha, date, taskId, archivedIdeaIds }`。
  - `deleteTask`: `{ task: DailyTaskLocator }`，无匹配返回 `alreadyDeleted: true`。
  - `saveFocusSession`: sessions 保留 `task` locator，`additionalSeconds` 全零跳过；全零返回 no-op；正时长要求严格匹配，legacy 任务同 commit 补 ID。

- [ ] **Step 1: 写失败测试**

Create `tests/task-operations.test.mjs` 使用日常测试的 snapshot/file/request 帮助：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { OPERATION_DEFINITIONS } from "../src/lib/operation-definitions.ts";
import { gitBlobOid } from "../src/lib/github-graphql.ts";
import { OperationError } from "../src/lib/write-contract.ts";
import { parseTasks, createTaskLocator, assertUniqueTaskIds } from "../src/lib/markdown-utils.ts";

const isoId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const daily = "# 当日日程\n\n- [ ] 旧任务 #p1\n\n---\n# 本日总结\n\n## 今日杂记\n";
const snap = (text = daily) => ({
  headOid: "a".repeat(40),
  files: new Map([["Journal/Daily/2026-07-01.md", { path: "Journal/Daily/2026-07-01.md", oid: gitBlobOid(text), text }]]),
  directories: new Map(),
});
const base = (kind, payload, extra = {}) => ({
  operationId: "38a7ac32-800e-4ac3-b328-9610214c2565",
  kind,
  targetDate: "2026-07-01",
  targetId: null,
  baseRevision: gitBlobOid(daily),
  payload,
  ...extra,
});

test("addTask generates UUID block ID and rejects duplicate locator/IDs", () => {
  const result = OPERATION_DEFINITIONS.addTask.plan(snap(), base("addTask", { text: "新任务", priority: "p1" }), { now: new Date(), digest: "d".repeat(64) });
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  const added = parseTasks(updated).find((task) => task.displayText === "新任务");
  assert.match(added.taskId, isoId);
  assert.equal(result.result.taskId, added.taskId);
});

test("setTaskDone assigns IDs to legacy target, cascaded descendants and changed ancestors in one plan", () => {
  const content = "- [ ] 父 #p2\n  - [ ] 子\n- [ ] 独立\n";
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[0], tasks);
  const result = OPERATION_DEFINITIONS.setTaskDone.plan(snap(content), base("setTaskDone", { task: locator, done: true }, { baseRevision: gitBlobOid(content) }), { now: new Date(), digest: "d".repeat(64) });
  const updated = Buffer.from(result.additions[0].contentsBase64, "base64").toString("utf8");
  const after = parseTasks(updated);
  assert.equal(after[0].done, true);
  assert.equal(after[1].done, true);
  assert.ok(after[0].taskId && after[1].taskId);
});

test("setTaskDone never flips a legacy same-name sibling and is idempotent", () => {
  const content = "- [ ] A\n  - [ ] same\n  - [ ] same\n";
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[2], tasks);
  const deleted = "- [ ] A\n  - [ ] same\n";
  assert.throws(() => OPERATION_DEFINITIONS.setTaskDone.plan(snap(deleted), base("setTaskDone", { task: locator, done: true }, { baseRevision: gitBlobOid(deleted) }), { now: new Date(), digest: "d".repeat(64) }), (e) => e instanceof OperationError && e.status === 409);
});

test("saveFocusSession ignores zero seconds and assigns a legacy task ID on positive write", () => {
  const zero = OPERATION_DEFINITIONS.saveFocusSession.plan(snap(), base("saveFocusSession", { sessionId: "s1", sessions: [{ task: createTaskLocator(parseTasks(daily)[0], parseTasks(daily)), baseDurationSeconds: 0, additionalSeconds: 0 }] }), { now: new Date(), digest: "d".repeat(64) });
  assert.equal(zero.additions.length, 0);
  const tasks = parseTasks(daily);
  const pos = OPERATION_DEFINITIONS.saveFocusSession.plan(snap(), base("saveFocusSession", { sessionId: "s2", sessions: [{ task: createTaskLocator(tasks[0], tasks), baseDurationSeconds: 0, additionalSeconds: 60 }] }), { now: new Date(), digest: "d".repeat(64) });
  const updated = Buffer.from(pos.additions[0].contentsBase64, "base64").toString("utf8");
  assert.match(updated, /⏱️1m/);
  assert.match(updated, /\^if-[0-9a-f-]+/);
});
```

同时确保 `setTaskDone` 完成带 `[[idea]]` 联动任务时，同一 plan additions 同时含日记与灵感 `status: completed`；`addSubtask` 对 legacy parent 同时补 parent ID 和 child ID。运行测试；Expected: FAIL。

- [ ] **Step 2: 实现操作定义与 helper**

- `operation-engine.ts` 的 `OperationKind` 增加 `"addTask" | "addSubtask" | "setTaskDone"`。
- `operation-definitions.ts` 引入 `randomUUID`、`assertUniqueTaskIds`、`appendTaskIdAtLine`、`parseTasks`、`createTaskLocator`。新增 `requireTaskLocator(value)` 校验所有字段（`taskId` 为 null 或 UUID、`indentLevel`/`occurrence` 整数非负、`parentOccurrence` null/整数非负）；`requireTaskText` 拒绝空串、换行、超过 `MAX_TASK_TEXT_LENGTH`（write-contract 新增 `2000`）；`validateTaskSnapshot(content)` 调 `assertUniqueTaskIds` 并拒绝文本中残留非法 `^if-` 标记。
- `addTask`：定位 daily、`requireRevisionForExisting`、`validateTaskSnapshot`、生成 `const taskId = randomUUID()`，构造规范行 `- [ ] ${text}${prioritySuffix} ^if-${taskId}`（仅在 priority !== "p2" 时带 `#pN`），用 `insertIntoDailySection` 写入，返回 result。
- `addSubtask`：strict locate parent；若 parent.taskId 为空，生成 `parentId` 并用 `appendTaskIdAtLine` 先补 parent；重新 `parseTasks` 后调用修改后的 `insertSubtaskLine` 插入新行（新行文本带 ` ^if-${childId}`），返回两个 taskId。`primaryPath`/paths 同 daily。
- `setTaskDone`：
  - `paths`/`expandPaths`：读取 snapshot 中 daily 文件，比较前后 completed linked idea IDs（沿用 `completedLinkedIdeaIds` 逻辑），把新完成的 `Inspiration/*.md` 纳入 expandPaths；plan 时对缺失启发式若 file 不存在则记录 `missingIdeaIds` 不阻断（与 updateDaily 一致）。
  - strict locate；`assertUniqueTaskIds`；若 `located.done === done` 且没有其他改动则返回 no-op（无 additions）。
  - 记录 old content；调用 `cascadeSetAtLine(file.text, located.lineNumber, done)`；对旧/新内容逐行 diff，找出状态变化的任务行（以及目标行），为缺少 taskId 的行调用 `appendTaskIdAtLine` 生成 UUID；按 Task 4/2 的联动逻辑把新完成 linked ideas 的 frontmatter 改 `completed` 加入 additions；result 返回 `taskId`（目标最终 ID）、`archivedIdeaIds`。
  - 目标找不到时抛 `OperationError(409, "TASK_NOT_FOUND", ...)`；重复 ID 抛 `OperationError(409, "DUPLICATE_TASK_ID", ...)`。
- `deleteTask`：使用 strict locator；无匹配保持 `alreadyDeleted: true` no-op；删除后用同一 changed-line 补 ID 逻辑处理受影响祖先；repeat duplicate IDs reject。
- `saveFocusSession`：校验 locator；`locateTask` strict；`additionalSeconds === 0` 的 session 跳过；若全为零返回 no additions/no-op；对正时长目标执行 `applyFocusSessionDurations`，其后对修改行补 ID（legacy）；`applyFocusSessionDurations` 改为使用新 strict `locateTask` 并保留 taskId 元数据；`baseDurationSeconds` 冲突仍 409。
- `updateDaily` 保留兼容测试但客户端不再使用（Task 10 移除调用）；新增契约测试确保 `daily-dashboard` 不调用 `updateDaily`。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test` → 全绿；重点 `tests/task-operations.test.mjs`、`daily-operations.test.mjs`、`focus-features.test.mjs`。Commit: `feat(s3): add persistent task operations`.

---

### Task 6: 灵感归档、恢复与永久删除确认

**Files:**
- Modify: `inspirations-farm-app/src/features/inspirations/inspiration-feed.tsx`
- Create: `inspirations-farm-app/tests/inspiration-archive-contract.test.mjs`

**Interfaces:**
- Consumes: S2 已存在的 `setInspirationStatus`（`active|completed`）、`deleteInspiration`、`apiOperation`。
- Produces: 普通操作「归档」→ `setInspirationStatus {status:"completed"}` + 可撤销恢复 `{status:"active"}`；永久删除独立菜单 + 标题二次确认 + 成功后才从列表移除；失败/待核对保留条目。

- [ ] **Step 1: 写失败契约测试**

Create `tests/inspiration-archive-contract.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../src/features/inspirations/inspiration-feed.tsx", import.meta.url), "utf8");

test("ordinary inspiration removal archives with undo and permanent delete requires confirmation", () => {
  assert.ok(!source.includes("pendingDelete"));
  assert.ok(!source.includes("3500"));
  assert.match(source, /apiOperation\\(\\s*"setInspirationStatus",\\s*\\{\\s*status:\\s*"completed"/);
  assert.match(source, /apiOperation\\(\\s*"setInspirationStatus",\\s*\\{\\s*status:\\s*"active"/);
  assert.match(source, /归档/);
  assert.match(source, /恢复/);
  assert.match(source, /永久删除/);
  assert.match(source, /permanentDeleteFor/);
  assert.match(source, /确认永久删除/);
  assert.match(source, /title/);
});

test("permanent delete is not optimistic and failures keep the item", () => {
  const start = source.indexOf("async function execPermanentDelete");
  assert.ok(start >= 0);
  const end = source.indexOf("async function", start + 10);
  const fn = source.slice(start, end === -1 ? undefined : end);
  assert.ok(!/setItems\\([^\\n]*filter/.test(fn.slice(0, fn.indexOf("if (result.ok)"))));
  assert.match(fn, /if \\(result\\.ok\\)[\\s\\S]*setItems\\(/);
  assert.match(fn, /result\\.state === "pending_verification"/);
});
```

Run test; Expected: FAIL (currently delayed delete with 3500ms; delete button labels 删除; no permanent confirmation).

- [ ] **Step 2: 实现 UI 状态机**

修改 `inspiration-feed.tsx`：
- 删除 `pendingDelete`/`execDelete`/`handleDelete`/`handleUndoDelete`/定时 useEffect；新增 `archivedNotice: { item: Inspiration; newSha: string } | null`。
- `handleArchive(item)`：调用 `apiOperation("setInspirationStatus", { status: "completed" }, { targetId: item.id, baseRevision: item.sha })`；仅在 `result.ok` 后从 `items` 移除，记 `newSha = String(result.result?.sha ?? item.sha)`，设置 `archivedNotice` 并 toast `已归档`；`pending_verification` 保留条目并提示核对，不自动重试；失败保留条目并显示错误。
- `handleRestoreArchived()`：调用 `setInspirationStatus { status: "active" }`，baseRevision 用 `archivedNotice.newSha`；成功后清 `archivedNotice` 并 `fetchItems()`；pending/失败保留提示。
- 卡片菜单拆分：
  - 普通项按钮文案 `归档`（调用 `onArchive`）；
  - 独立菜单项 `永久删除…`（调用 `onRequestPermanentDelete(item)`），点击后设置 `permanentDeleteFor`；
  - 渲染确认对话框/内联面板，标题展示 `item.title`，按钮 `取消`/`确认永久删除`；确认后调用 `execPermanentDelete(item)`。
- `execPermanentDelete(item)`：设置 `actionLoading`，调用 `apiOperation("deleteInspiration", {}, { targetId: item.id, baseRevision: item.sha })`；`result.ok` 分支才执行 `setItems(prev => prev.filter(i => i.path !== item.path))` 并关确认；`pending_verification` 显示独立待核对提示且保留条目；失败保留条目并显示错误；finally 恢复 loading。未成功前不做任何乐观移除。
- 归档撤销提示条显示 `已归档「title」` + `恢复` 按钮；不使用虚假定时撤销。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test` → 全绿；typecheck/lint/build 通过。Commit: `fix(s3): archive-first inspiration actions`.

---

### Task 7: 专注状态 v3、严格迁移、零秒不写与按 session 清理

**Files:**
- Modify: `inspirations-farm-app/src/lib/focus-timer-state.ts`
- Modify: `inspirations-farm-app/src/lib/focus-duration.ts`
- Modify: `inspirations-farm-app/src/lib/focus-session.ts`
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`（移除自动清除与零秒保存）
- Create: `inspirations-farm-app/tests/focus-migration.test.mjs`
- Modify: `inspirations-farm-app/tests/focus-features.test.mjs`

**Interfaces:**
- Consumes: Task 2 严格 `locateTask`/`DailyTaskLocator`；Task 5 `saveFocusSession`；`parseTasks`。
- Produces: `FocusTimerState` version 3 字段 `ownerId`、`sessionId`、`date`、`path`、带 `taskId` 的 `task`/session locator；`FocusTimerReadResult`（`{kind:"empty"|"ok"|"needs-resolution", raw?, state?, reason?}`）；`migrateFocusTimerState(value, tasks)`；`readFocusTimerStorage(tasks)`；`clearFocusTimerState(sessionId?)`；`takeOverFocusTimer(state, ownerId)`；`isFocusOwner`；`applyFocusSessionDurations` 跳过零时长。

- [ ] **Step 1: 写失败测试**

Create `tests/focus-migration.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import {
  clearFocusTimerState,
  createFocusTimerState,
  isFocusOwner,
  migrateFocusTimerState,
  parseFocusTimerState,
  takeOverFocusTimer,
  FOCUS_TIMER_STORAGE_KEY,
} from "../src/lib/focus-timer-state.ts";
import { createTaskLocator, parseTasks } from "../src/lib/markdown-utils.ts";
import { applyFocusSessionDurations } from "../src/lib/focus-session.ts";

const id = "11111111-1111-4111-8111-111111111111";
const content = `- [ ] 任务 A ^if-${id}\\n- [ ] same\\n- [ ] same\\n`;

test("v2 locator migrates strictly only when task match is unambiguous", () => {
  const tasks = parseTasks(content);
  const locator = createTaskLocator(tasks[0], tasks);
  const v2 = {
    version: 2, sessionId: "s1", date: "2026-07-01", path: "Journal/Daily/2026-07-01.md",
    task: { lineNumber: 0, text: "任务 A", indent: "", parentText: null },
    targetMode: "task", sessions: [{ taskLocator: { lineNumber: 0, text: "任务 A", indent: "", parentText: null }, elapsedSeconds: 12, baseDurationSeconds: 0 }],
    activeSessionIndex: 0, segmentStartedAt: 1000, segmentElapsedSeconds: 0, isPaused: true,
  };
  const migrated = migrateFocusTimerState(v2, tasks);
  assert.equal(migrated?.version, 3);
  assert.equal(migrated?.task.taskId, id);
  assert.equal(migrated?.sessions[0].taskLocator.taskId, id);
  assert.equal(migrated?.ownerId, "legacy");

  const ambiguous = migrateFocusTimerState({ ...v2, task: { lineNumber: 2, text: "same", indent: "", parentText: null }, sessions: [{ taskLocator: { lineNumber: 2, text: "same", indent: "", parentText: null }, elapsedSeconds: 12, baseDurationSeconds: 0 }] }, tasks);
  assert.equal(ambiguous, null);
});

test("ownership takeover updates owner and clearing requires matching sessionId", () => {
  const tasks = parseTasks(content);
  const state = createFocusTimerState({ date: "2026-07-01", path: "Journal/Daily/2026-07-01.md", task: createTaskLocator(tasks[0], tasks), sessions: [{ taskLocator: createTaskLocator(tasks[0], tasks), baseDurationSeconds: 0 }] }, 1000, "session-1", "tab-a");
  assert.equal(isFocusOwner(state, "tab-a"), true);
  const taken = takeOverFocusTimer(state, "tab-b");
  assert.equal(isFocusOwner(taken, "tab-b"), true);
  assert.equal(taken.sessionId, state.sessionId);
  assert.equal(state.ownerId, "tab-a");
});

test("all-zero focus session makes no markdown changes", () => {
  const tasks = parseTasks(content);
  const updated = applyFocusSessionDurations(content, [{ task: createTaskLocator(tasks[0], tasks), baseDurationSeconds: 0, additionalSeconds: 0 }]);
  assert.equal(updated, content);
});
```

Run: Expected FAIL (no ownerId/version 3, ambiguous locator might match, zero might add 1m).

- [ ] **Step 2: 实现 v3 状态与迁移**

`focus-timer-state.ts`：
- v3 schema：
```ts
export interface FocusTimerState {
  version: 3;
  sessionId: string;
  ownerId: string;
  date: string;
  path: string;
  task: DailyTaskLocator;
  targetMode: "task" | "subtasks";
  sessions: FocusTargetSession[];
  activeSessionIndex: number;
  segmentStartedAt: number;
  segmentElapsedSeconds: number;
  isPaused: boolean;
}
```
- `createFocusTimerState(target, now, sessionId, ownerId = "legacy")` 写入 v3；session 校验 `taskLocator` 通过新 locator 校验。
- `parseFocusTimerState(value)` 仅接受 v3（校验 `ownerId` 非空、版本 3 等）；`migrateFocusTimerState(raw, tasks)`：
  - v2/v1 先验证形状；用 `parseTasks` 的 tasks 解析旧 locator，若旧 locator 无 taskId，用严格 `locateTask` 只匹配唯一项；成功时生成 `taskId`（如果匹配任务有）并构造 v3（`ownerId: "legacy"`），保留 elapsed/base/segment 字段；匹配失败/歧义返回 `null`，**不删除原始存储**。
  - v2 `session.taskLocator` 也按同一严格规则迁移；任一 session 失败整体返回 null。
- `readFocusTimerStorage(tasks)`：读取 localStorage；空 → `{kind:"empty"}`；JSON 解析失败或 v3 校验失败 → `{kind:"needs-resolution", raw, reason:"invalid"}`，**移除操作只由显式 discard**；v3 → `{kind:"ok", state}`；旧版本迁移成功 → `{kind:"ok", state, migrated:true}` 并回写 v3；迁移失败 → `{kind:"needs-resolution", raw, reason:"legacy-ambiguous"}` 并保留原 raw。
- `saveFocusTimerState` 写 v3；`clearFocusTimerState(sessionId?)`：无参数时显式丢弃；传 sessionId 时读取 raw 仅在其 sessionId 匹配才删除；不匹配保留。
- `takeOverFocusTimer(state, ownerId)` 返回新 state（同 sessionId，新 ownerId）；`isFocusOwner(state, ownerId)`；`FOCUS_TIMER_CHANNEL = "farm-focus-timer"` 常量。
- `focus-duration.ts`/`focus-session.ts`：`applyFocusSessionDurations` 跳过 `additionalSeconds === 0`；若全部 session 被跳过且没有内容变化返回原 content；正时长仍按既有最小 1 分钟规则累计；`formatSecondsToMdDuration` 保持正时长；零秒操作在 `saveFocusSession` 返回 additions=[] no-op。
- `daily-dashboard.tsx`：`handleSaveFocusSession` 计算 `sessionsWithTime`；`totalAdditional === 0` 时直接 `toast.info("没有可保存的专注时长")`、返回 `true`（清理计时，不调用 API/不写）；移除按 `stored.date/path` 不匹配自动 `clearFocusTimerState()` 的逻辑，改由 Task 8 恢复提示处理。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test`；typecheck/lint/build 通过。Commit: `feat(s3): version 3 focus state migration`.

---

### Task 8: 专注跨标签所有权与跨日恢复提示

**Files:**
- Modify: `inspirations-farm-app/src/lib/focus-timer-state.ts`（若需导出 owner 检查）
- Modify: `inspirations-farm-app/src/features/focus/focus-timer.tsx`
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Create: `inspirations-farm-app/src/lib/focus-tab-owner.ts`
- Create: `inspirations-farm-app/tests/focus-tab-contract.test.mjs`
- Create: `inspirations-farm-app/tests/focus-tab-owner.test.mjs`

**Interfaces:**
- Consumes: Task 7 `FocusTimerState` v3、`readFocusTimerStorage`、`saveFocusTimerState`、`clearFocusTimerState(sessionId)`、`takeOverFocusTimer`、`isFocusOwner`。
- Produces: `getTabOwnerId()`（per-tab sessionStorage/内存 ID）；`broadcastFocusState(state)`/`subscribeFocusState(listener)`（BroadcastChannel "farm-focus-timer"，无 BroadcastChannel 时回退 storage 事件）；`FocusTimer` 显示非 owner 提示与显式「接管计时」；DailyDashboard 跨日未保存专注提示与保存到原日期。

- [ ] **Step 1: 写失败契约测试**

Create `tests/focus-tab-owner.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { createFocusTimerState, isFocusOwner, takeOverFocusTimer } from "../src/lib/focus-timer-state.ts";
import { createTaskLocator, parseTasks } from "../src/lib/markdown-utils.ts";

test("another tab must explicitly take over before owning the same session", () => {
  const tasks = parseTasks("- [ ] 任务");
  const state = createFocusTimerState({ date: "2026-07-01", path: "Journal/Daily/2026-07-01.md", task: createTaskLocator(tasks[0], tasks), sessions: [{ taskLocator: createTaskLocator(tasks[0], tasks), baseDurationSeconds: 0 }] }, 1000, "s1", "tab-a");
  assert.equal(isFocusOwner(state, "tab-b"), false);
  const taken = takeOverFocusTimer(state, "tab-b");
  assert.equal(isFocusOwner(taken, "tab-b"), true);
  assert.equal(taken.sessionId, "s1");
});
```

Create `tests/focus-tab-contract.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("focus timer uses BroadcastChannel ownership, explicit takeover and session-scoped clear", () => {
  const timer = read("../src/features/focus/focus-timer.tsx");
  assert.match(timer, /BroadcastChannel|focus-tab-owner/);
  assert.match(timer, /接管/);
  assert.match(timer, /isFocusOwner/);
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  assert.ok(!daily.includes("stored.date !== date") || !daily.includes("clearFocusTimerState()"));
  assert.match(daily, /原日期|保存到原日期|继续原日期/);
  assert.match(daily, /clearFocusTimerState\\(.*sessionId|discardFocusTimer/);
});
```

Run: Expected FAIL.

- [ ] **Step 2: 实现 BroadcastChannel 与跨日 UI**

- 新增 `src/lib/focus-tab-owner.ts`：
```ts
export const FOCUS_TIMER_CHANNEL = "farm-focus-timer";
export function getTabOwnerId(): string {
  if (typeof window === "undefined") return "server";
  const key = "farm_focus_tab_id";
  let id = sessionStorage.getItem(key);
  if (!id) { id = crypto.randomUUID(); sessionStorage.setItem(key, id); }
  return id;
}
export function broadcastFocusState(state: FocusTimerState): void {
  if (typeof window === "undefined") return;
  if ("BroadcastChannel" in window) {
    const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
    channel.postMessage({ type: "state", state });
    channel.close();
  } else window.dispatchEvent(new CustomEvent("farm-focus-state", { detail: state }));
}
export function subscribeFocusState(listener: (state: FocusTimerState) => void): () => void { /* BroadcastChannel + fallback event */ }
```
- `FocusTimer`：
  - `ownerId = getTabOwnerId()`；从 `initialState` 读取；监听 `subscribeFocusState`，若是同一 `sessionId` 且来自其他 owner，记录 `otherOwnerActive=true`；显示 `另一标签页正在计时` + `接管计时` 按钮；非 owner 时禁用暂停/切换/保存/中止并阻止本地保存覆盖；点击接管调用 `takeOverFocusTimer(state, ownerId)`、保存、广播、清除提示。
  - 每次 pause/resume/switch/finalize 后 `saveFocusTimerState` + `broadcastFocusState`；`handleComplete` 成功时只 `clearFocusTimerState(finalizedState.sessionId)`；`handleAbort` 仅清除当前 sessionId（若存储在期间被其他 session 替换则不删）。
- DailyDashboard：
  - 移除所有因 `stored.date !== date || stored.path !== state.path` 自动 `clearFocusTimerState()` 的逻辑。
  - 挂载时使用 `readFocusTimerStorage(parseTasks(state.content))`（若当前页面无 tasks，仍保留 raw 不删除）；若 `needs-resolution` 显示 `专注记录待核对，原始数据已保留` 提示，不自动清理；若 `state.date !== date` 显示跨日恢复面板：展示日期、`继续原日期计时`（打开 FocusTimer 使用存储的 state，即使当前页面没有该任务；`targetLabels` 从存储 session locator 文本生成）、`保存到原日期`（调用 `handleSaveFocusSession` 时 `targetDate = state.date`，通过 `/api/daily?date=...` 取得原日 baseRevision，操作成功后刷新当前页面且不丢原日记录）、`丢弃`（显式调用 `clearFocusTimerState(sessionId)` 后清除面板）；原日期任务找不到时禁用保存并保留提示。
  - `handleSaveFocusSession(timer)` 使用 `timer.date`（非 viewDate）作为 `targetDate`，baseRevision 若 `timer.date !== date` 从 `GET /api/daily?date=${timer.date}` 读取；成功后只刷新当前 viewDate；若 `timer.date === date` 用当前 `state.sha`。
- 监听 `storage`/BroadcastChannel 清理/更新焦点状态，确保多标签只有显式接管者能保存。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test`；typecheck/lint/build 通过。Commit: `feat(s3): coordinate focus timer tabs and cross-day state`.

---

### Task 9: 请求代次、事件来源 ID 与按日期/卡片隔离草稿

**Files:**
- Create: `inspirations-farm-app/src/lib/request-generation.ts`
- Create: `inspirations-farm-app/src/lib/date-drafts.ts`
- Create: `inspirations-farm-app/src/lib/content-events.ts`
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Modify: `inspirations-farm-app/src/features/jottings/jottings-card.tsx`
- Modify: `inspirations-farm-app/src/features/inspirations/inspiration-feed.tsx`
- Create: `inspirations-farm-app/tests/request-generation.test.mjs`
- Create: `inspirations-farm-app/tests/date-drafts.test.mjs`
- Modify: `inspirations-farm-app/tests/client-operations-contract.test.mjs`

**Interfaces:**
- Consumes: Task 1 `useLogicalDay().viewDate`；Task 6 归档 UI；现有 `apiFetch`/`apiOperation`。
- Produces: `createRequestGate()`；`saveDateDraft(scope, date, value)`/`loadDateDraft(scope, date)`/`clearDateDraft(scope, date)`；`DailyUpdatedDetail` 统一含 `sourceId`；组件 `sourceIdRef`；灵感 append 草稿 `Record<ideaId, string>`。

- [ ] **Step 1: 写失败测试**

Create `tests/request-generation.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { createRequestGate } from "../src/lib/request-generation.ts";

test("only the latest request token may commit state", () => {
  const gate = createRequestGate();
  const first = gate.begin();
  const second = gate.begin();
  assert.equal(gate.isLatest(first), false);
  assert.equal(gate.isLatest(second), true);
  gate.cancel();
  assert.equal(gate.isLatest(second), false);
});
```

Create `tests/date-drafts.test.mjs`（提供内存 storage mock 或测试纯 `draftStorageKey`/序列化函数；避免依赖浏览器）：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { draftStorageKey } from "../src/lib/date-drafts.ts";

test("drafts are isolated by scope and date", () => {
  assert.notEqual(draftStorageKey("jottings-note", "2026-07-01"), draftStorageKey("jottings-note", "2026-07-02"));
  assert.notEqual(draftStorageKey("jottings-note", "2026-07-01"), draftStorageKey("daily-task", "2026-07-01"));
});
```

在 `client-operations-contract.test.mjs` 加：

```js
test("client requests use generation gates, sourced events and per-idea append drafts", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  const jottings = read("../src/features/jottings/jottings-card.tsx");
  const feed = read("../src/features/inspirations/inspiration-feed.tsx");
  for (const source of [daily, jottings, feed]) {
    assert.match(source, /createRequestGate/);
    assert.match(source, /sourceId/);
    assert.match(source, /detail\\.sourceId/);
  }
  assert.ok(!daily.includes('new CustomEvent("daily:updated")'));
  assert.ok(!jottings.includes('new CustomEvent("daily:updated")'));
  assert.match(jottings, /loadDateDraft|saveDateDraft/);
  assert.match(feed, /appendDrafts/);
  assert.match(feed, /appendDrafts\\[item\\.id\\]/);
  assert.ok(!feed.includes('const [appendText, setAppendText] = useState("")'));
});
```

Run: Expected FAIL helpers/source patterns absent.

- [ ] **Step 2: 实现请求门、事件协议与草稿**

- `request-generation.ts`：
```ts
export function createRequestGate() {
  let current = 0;
  return {
    begin: () => ++current,
    isLatest: (token: number) => token === current,
    cancel: () => { current += 1; },
  };
}
```
- `date-drafts.ts`：
```ts
export function draftStorageKey(scope: string, date: string) { return `farm_draft:${scope}:${date}`; }
export function loadDateDraft(scope: string, date: string): string {
  if (typeof window === "undefined") return "";
  try { return localStorage.getItem(draftStorageKey(scope, date)) ?? ""; } catch { return ""; }
}
export function saveDateDraft(scope: string, date: string, value: string): void {
  if (typeof window === "undefined") return;
  try { if (value) localStorage.setItem(draftStorageKey(scope, date), value); else localStorage.removeItem(draftStorageKey(scope, date)); } catch {}
}
export function clearDateDraft(scope: string, date: string): void { saveDateDraft(scope, date, ""); }
```
- `content-events.ts`：统一类型
```ts
export interface DailyUpdatedDetail { sourceId: string; date: string; path: string; sha: string; content: string; }
export const INSPIRATION_UPDATED_EVENT = "inspiration:updated";
```
- 三个组件：组件内 `const sourceId = useRef(crypto.randomUUID()).current`（SSR 安全：useRef 初始化函数仅在客户端执行？用 `useRef<string>("")` + effect 设置或模块函数；实现确保不产生 hydration 差异）；`const gateRef = useRef(createRequestGate())`；每个 fetch 开头 `const token = gateRef.current.begin()`，`await` 后 `if (!gateRef.current.isLatest(token)) return;` 再 `setNotes/setState/setItems`；卸载/日期切换调用 `gate.cancel()`。
- 替换所有 `new CustomEvent("daily:updated")` 为带 detail 的事件 `{sourceId, date, path, sha, content}`；DailyDashboard/JottingsCard 监听时 `if (detail.sourceId === sourceId.current) return;` 且仅在 `detail.date === date` 时应用；detail 缺失或日期不匹配时不得触发当前日期的 refetch 覆盖（可忽略）；`inspiration:updated` 也带 `sourceId`，监听器忽略自身并调用带 gate 的 fetch。
- `JottingsCard` noteText 通过 `loadDateDraft("jottings-note", date)` 初始化，`viewDate` 变化时保存旧草稿并加载新草稿；成功 `addNote` 仅清当前日期草稿；`DailyDashboard` 的 `newTask`/`subText` 按 viewDate 保存草稿（可选同类实现，测试要求至少 jottings + 灵感 append）。
- `InspirationFeed`：`appendingId` 继续表示当前展开卡片，但草稿改为 `const [appendDrafts, setAppendDrafts] = useState<Record<string, string>>({})`；卡片收 `appendText={appendDrafts[item.id] ?? ""}`，`onAppendTextChange={(text) => setAppendDrafts(prev => ({...prev, [item.id]: text}))}`；`handleAppend` 成功后仅清理该 item.id 的草稿并关闭该卡片，不清其他卡片草稿；`handleAppendToggle` 不再重置全局文本。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test` → 全绿；typecheck/lint/build 通过。Commit: `fix(s3): gate client requests and isolate drafts`.

---

### Task 10: Daily/Jottings 客户端迁移到任务操作与逻辑日

**Files:**
- Modify: `inspirations-farm-app/src/features/daily/daily-dashboard.tsx`
- Modify: `inspirations-farm-app/src/features/jottings/jottings-card.tsx`
- Modify: `inspirations-farm-app/src/features/inspirations/inspiration-feed.tsx`
- Create: `inspirations-farm-app/tests/client-task-ui-contract.test.mjs`

**Interfaces:**
- Consumes: Task 1 `useLogicalDay`；Task 5 `addTask`、`addSubtask`、`setTaskDone`、`deleteTask`、`saveFocusSession`；Task 2 `DailyTask.taskId`/严格 locator；Task 7/8 专注状态；Task 9 gate/events/drafts。
- Produces: DailyDashboard 仅通过新任务操作写入；任务状态按目标值提交；用服务端权威响应更新 state；Jottings 使用 `viewDate` 且 `dailySha` 随事件更新；灵感 push 使用 `viewDate`。

- [ ] **Step 1: 写失败契约测试**

Create `tests/client-task-ui-contract.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("daily dashboard uses target-value task operations and never full-document updateDaily", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  assert.ok(!daily.includes('apiOperation("updateDaily"'));
  for (const kind of ["addTask", "addSubtask", "setTaskDone", "deleteTask", "saveFocusSession"]) {
    assert.match(daily, new RegExp(`apiOperation\\(\\s*"${kind}"`));
  }
  assert.match(daily, /done: true|done: false/);
  assert.match(daily, /createTaskLocator/);
  assert.match(daily, /taskId/);
});
```

Run: Expected FAIL (`updateDaily` still used; addTask etc absent).

- [ ] **Step 2: 迁移 DailyDashboard 处理函数**

- `handleToggle(index)`：
  - 用 `const task = state.tasks[index]`；构造 locator `const locator = createTaskLocator(task, state.tasks)`；调用 `apiOperation("setTaskDone", { task: locator, done: !task.done }, { targetDate: date, baseRevision: state.sha })`；不发送翻转动作，不客户端 cascade；服务端返回权威 content/sha；成功后 `publishDaily`；若返回 `archivedIdeaIds` 派发带来源 ID 的 `inspiration:updated`；`STALE_REVISION`/`HEAD_CONFLICT` 显示冲突提示并刷新一次（只读 GET），不本地猜测重放；`pending_verification` 沿用 S2 待核对 UI（保留 operationId、核对按钮、核对前禁止继续写）。
  - 触发前若运行中专注任务与目标 taskId/严格匹配一致，保留原提示。
- `handleAddTask`：调用 `apiOperation("addTask", { text, priority: taskPriority }, { targetDate: date, baseRevision: state.sha })`；成功后清空输入/草稿、`publishDaily`；若服务端 `TASK_NOT_FOUND`/冲突按结果提示；不再使用 `insertIntoDailySection` 在客户端构造全文。
- `handleAddSub`：调用 `apiOperation("addSubtask", { parent: createTaskLocator(parentTask, state.tasks), text: subText.trim() }, { targetDate: date, baseRevision: state.sha })`；成功后清空子任务输入并 `publishDaily`。
- `handleDeleteTask`：使用 `deleteTask` payload `{ task: createTaskLocator(task, state.tasks) }`；若 result `alreadyDeleted` 刷新权威状态；成功 `publishDaily`；无需传全文。
- `handleSaveFocusSession`：按 Task 8 的跨日 targetDate/baseRevision 逻辑；payload sessions 的 `task` 使用 `createTaskLocator`（含 taskId）；零秒不调用；成功后 `publishDaily` 并派发 `inspiration:updated`（若服务端归档联动）。
- `publishDaily(content, sha, path)` 事件 detail 必须 `{ sourceId, date, path, sha, content }`；不再直接设置本地 `cascadeToggleAtLine`/`insertSubtaskLine`/`insertIntoDailySection`；移除这些 import。
- Jottings：所有 `/api/daily?date=${date}`、mutation `targetDate: date` 使用 `useLogicalDay().viewDate`；事件 detail 带 `hash/sha` 更新 `dailySha`；监听 `detail.date === date` 才应用；请求 gate 防旧响应覆盖；切换日期时用 gate cancel 旧请求并按 viewDate 加载。
- InspirationFeed `handlePushToDaily` 使用 `viewDate`；成功后不发送 detail-less 事件，派发带 sourceId 的 `inspiration:updated`/daily detail（通过 `apiFetch` 获取最新 daily 或让 Daily 监听 GET 刷新；允许带 sourceId 的触发事件，监听方必须忽略自身）。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test`；typecheck/lint/build 通过。Commit: `feat(s3): migrate daily UI to task operations`.

---

### Task 11: ProxiedImage 重置与 WebP 实际编码校验

**Files:**
- Modify: `inspirations-farm-app/src/components/proxied-image.tsx`
- Modify: `inspirations-farm-app/src/lib/image-compress.ts`
- Create: `inspirations-farm-app/tests/media-client-contract.test.mjs`

**Interfaces:**
- Consumes: 现有 `loadObjectUrl` 与 `compressImage`。
- Produces: URL 变化时重置 `objectUrl`/`failed` 并忽略旧异步结果；`resolveEncodedFormat(blobType, fallback)` 校验 `blob.type`，非 `image/webp` 回退 JPEG。

- [ ] **Step 1: 写失败测试**

```js
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolveEncodedFormat } from "../src/lib/image-compress.ts";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("proxied image resets state when src changes", () => {
  const source = read("../src/components/proxied-image.tsx");
  assert.match(source, /setObjectUrl\\(.*null|setObjectUrl\\(getCachedObjectUrl/);
  assert.match(source, /setFailed\\(false\\)/);
});

test("webp output is only used when canvas returned a real webp blob", () => {
  assert.equal(resolveEncodedFormat("image/webp", "jpg"), "webp");
  assert.equal(resolveEncodedFormat("image/png", "jpg"), "jpg");
  assert.equal(resolveEncodedFormat("", "jpg"), "jpg");
});
```

Run: Expected FAIL.

- [ ] **Step 2: 实现**

`proxied-image.tsx` 用带 URL 绑定的 state 派生，避免 effect body 同步 setState：

```ts
const [loaded, setLoaded] = useState<{ url: string; objectUrl: string | null; failed: boolean }>({
  url: url ?? "",
  objectUrl: url && url.startsWith(ATTACHMENT_SRC_PREFIX) ? getCachedObjectUrl(url) ?? null : null,
  failed: false,
});
const current = loaded.url === url ? loaded : {
  url: url ?? "",
  objectUrl: url && url.startsWith(ATTACHMENT_SRC_PREFIX) ? getCachedObjectUrl(url) ?? null : null,
  failed: false,
};
const objectUrl = current.objectUrl;
const failed = current.failed;
useEffect(() => {
  if (!url || !url.startsWith(ATTACHMENT_SRC_PREFIX)) return;
  let cancelled = false;
  loadObjectUrl(url).then(
    (nextUrl) => { if (!cancelled) setLoaded({ url, objectUrl: nextUrl, failed: false }); },
    (err) => { if (!cancelled && !(err instanceof AuthError)) setLoaded({ url, objectUrl: null, failed: true }); },
  );
  return () => { cancelled = true; };
}, [url]);
```
URL 变化后 `current` 立即回到新 URL 的缓存值或 loading 状态，不显示上一 URL 的 objectUrl 或 failed。

`image-compress.ts`：导出
```ts
export function resolveEncodedFormat(blobType: string, fallback: "jpg" | "webp" = "jpg"): "jpg" | "webp" {
  return blobType === "image/webp" ? "webp" : fallback;
}
```
WebP 分支 `const webp = await canvasToBlob(canvas, "image/webp", 0.85); if (webp && webp.type === "image/webp") { blob = webp; ext = "webp"; }`；否则走 `flattenToJpeg`；若最终 blob.type 不支持 WebP 必须使用 jpg 扩展名与 `image/jpeg` 类型。

- [ ] **Step 3: 运行并提交**

Run: `npm --prefix inspirations-farm-app test`；typecheck/lint/build 通过。Commit: `fix(s3): reset proxied images and verify webp encoding`.

---

### Task 12: S3 浏览器回归、真实测试仓库验证与 Phase 3 证据

**Files:**
- Create: `inspirations-farm-app/tests/e2e/tasks.spec.ts`
- Create: `inspirations-farm-app/tests/e2e/logical-day.spec.ts`
- Modify: `inspirations-farm-app/tests/operations-smoke.mjs` 或新增 `tests/task-operations-smoke.mjs` + `package.json` script `test:task-operations`
- Modify: `inspirations-farm-app/progress.txt`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`
- Create: `docs/plan/inspirations-farm-v2/2026-12-23-s3-verification.md`

**Interfaces:**
- Consumes: Task 1–11 全部产物；S2 E2E 生产模式、mock Upstash 3101、GitHub 录制代理 3102、隔离测试 vault。
- Produces: V05–V07 E2E 证据、test-vault 多任务操作/legacy ID 补全/冲突证据、Phase 3 文档与回退说明。

- [ ] **Step 1: 写 E2E 与真实测试仓库脚本**

`tests/e2e/tasks.spec.ts`：
- 用 `page.clock.install({ time: new Date("2026-08-01T04:30:00+08:00") })` 固定在逻辑日 `2026-08-01`；登录后通过 API `createDaily`（或 `addTask`）建立 fixture；页面 `/` 验证：
  - 添加任务、完成/取消完成（`setTaskDone` 目标值）、添加子任务、删除含围栏代码块任务后保留围栏外的 sibling；元素文本包含 `^if-` 不显示（displayText 去掉 ID）且 markdown 中保留 ID；重复操作/刷新后不产生重复 ID；失败/冲突显示 409 提示不伪造状态。
- `tests/e2e/logical-day.spec.ts`：
  - 固定时钟 `2026-08-01 03:59 +08`，加载页面读取 `2026-08-01`；推进到 `04:00:05`，验证出现“新的一天已开始”提示、页面仍使用 `2026-08-01`；点击切换后请求/显示变为 `2026-08-02`；未点击期间添加任务写回 `2026-08-01`。使用页面上可见日期/请求监听验证，不读取真实 vault。
- 真实测试仓库 `tests/task-operations-smoke.mjs`：只允许 `RUN_GITHUB_INTEGRATION=1` + `TEST_REPO_NAME === "inspirations-farm-test-vault"`；在专用日期 `2099-12-29` 通过 `executeOperation` 调 `addTask`、`addSubtask`、`setTaskDone`，验证 commit 中生成 `^if-` ID、legacy 任务补 ID、HEAD 冲突/重复 operationId 不产生第二次追加，并回读验证。不要在测试仓库写入真实用户日期；结束后不重写历史。

- [ ] **Step 2: 运行完整质量门**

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

Expected: 全部 PASS；E2E 包含 auth、operations、tasks、logical-day、render-regression、sw-cache。若真实 vault 测试失败先查 fixture/时钟，不跳过。

- [ ] **Step 3: 记录 Phase 3 证据**

向 `04-verification.md` 追加 `## 17. Phase 3 验证记录（2026-12-23）`，按实际结果记录：
- V05：逻辑日 03:59/04:01 提示与点击切换；无自动切换；同名任务消失不误写；重复 ID 拒绝；旧专注迁移严格；零秒不写；多标签显式接管；外部 rollover 样例核对结果（passed / not-run 需明确）。
- V06：混合缩进、围栏代码删除、祖先级联、空杂记、summary 边界、多反引号、括号文件名、代码标题、不存在日期逐项结果。
- V07：请求代次防旧响应、归档恢复、永久删除二次确认/失败保留、草稿隔离、图片 URL 切换、WebP 实际编码结果。
- 命令实际输出摘要、未运行项（真实 Vercel/WAF/Upstash/真机/离线 V12、S4 规模与 CI）、回退说明：保留原任务 ID、草稿、未保存专注与 pending 清单；不删除 vault 历史；不改写任务 ID。
- 创建 `docs/plan/inspirations-farm-v2/2026-12-23-s3-verification.md`，结构与 S1/S2 验证记录一致，并更新 `progress.txt` 的 Done/Doing/Next/Bugs。
- 结束时不得开始 S4 或部署，等待 Phase 3 证据复核批准。

- [ ] **Step 4: 提交并推送**

`git add` 本计划涉及的全部 S3 文件与验证文档；`git commit -m "docs(verification): record phase 3 task and logical-day evidence"`；`git push`（按用户授权）。若发现新问题，记录并回到对应任务 RED→GREEN，不带着红灯提交。

---

## End of Phase 3 Plan

批准后实施顺序：Pre-flight → Task 1 → Task 2 → Task 3 → Task 4 → Task 5 → Task 6 → Task 7 → Task 8 → Task 9 → Task 10 → Task 11 → Task 12。每个 Task 完成后按约定自动 commit + push，并在 ledger 记录完成与任何 Ruling；不提前进入 S4。
