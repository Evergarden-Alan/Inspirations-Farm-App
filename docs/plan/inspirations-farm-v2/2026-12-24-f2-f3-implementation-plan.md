# F2 / F3 实施计划（R2 / R3）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复独立复核 R2（任务身份：App 创建与灵感推入统一写入唯一末尾块 ID，区分 Obsidian 引用与定义）与 R3（快速记录/捕获的未知结果绑定原 `operationId`、保留草稿/目标日期、提供核对，不自动重放或换 ID）。

**Architecture:** F2 在 `markdown-utils` 提供共享的块 ID 定义/引用判定，`operation-definitions` 的校验与 `pushIdeaToDaily` 复用；JS 与 Hermes 使用同一份语义 fixture。F3 新增客户端 `PendingOperationRegistry` + `usePendingOperations` hook 与共享提示组件，jottings、capture-fab、inspiration-feed 的所有写入口先分配 `operationId`，未决时锁定同一意图并提供 `getOperationStatus` 核对，确认后按原目标日期/列表重新读取，不信任 `duplicate` 空 `result`。

**Spec:** `2026-12-24-independent-review.md` R2/R3、`11-product-roadmap.md` F2/F3、`02-contracts.md` §1/§3、`04-acceptance.md` V03–V07。

## Baseline and Non-Goals

- 基线：`main@347a129`。保留工作区现有未提交文件；不自动改写历史提交、不迁移历史库、不批量补旧任务 ID。
- F2 范围：`pushIdeaToDaily` 与 App 新任务 ID 一致；引用/定义区分；拒绝多重定义、畸形定义、同文件重复定义；推入后勾选/归档同提交；No migration。
- F3 范围：杂记新增与图片附加、全局灵感快速捕获、灵感页创建/追加/推送到今日/完成/归档/恢复/删除；统一未决操作、核对与草稿保护。不新增离线正文持久化、不改服务端冲突语义、不新增 API。
- 禁止访问真实 vault/生产 Hermes；测试只用隔离测试仓库/合成响应；不打印凭证或私人正文。

## Global Constraints

- 所有写仍只走 `POST /api/operations`，`operationId` 首次提交前分配且同一用户意图复用；未知结果只允许 GET `/api/operations/{id}` 核对，禁止自动重放或重新分配 ID。
- `duplicate`/无 `result` 的确认不得当作新文档空内容覆盖本地状态；确认后按目标日期/列表重新读取。
- 不把正文写入 localStorage 新键；jottings 继续用既有 `date-drafts` 草稿，pending 仅会话内存。
- 每个任务先写失败测试并实际跑红，再最小实现跑绿；全量 `npm test`、typecheck、lint、build、相关 E2E 通过后提交。

## Review Focus

- 引用出现在 `[[note#^if-<uuid>|alias]]` 或被推入链接标题含 `^if-` 时，不误算定义，也不生成非法任务行。
- 409/202 待核对后再次按 Enter/点击/重复点击不产生第二个 POST 或新 `operationId`；断连导致的 pending 同样锁定。
- 核对状态仍非 committed 时保留 pending、草稿和原日期；committed 时旧日期 pending 不覆盖当前新日期视图。
- `duplicate` 空 `result` 不把笔记/追加/灵感当空内容覆盖；列表与笔记通过 GET 重新读取。
- 跨标签页关闭/重开不承诺恢复（O1 边界），但同一页面内组件状态与日期切换必须保留 pending/草稿。

---

### Task 1: 共享任务块 ID 语义（引用 vs 定义）

**Files:**
- Modify: `inspirations-farm-app/src/lib/markdown-utils.ts`
- Modify: `inspirations-farm-app/src/lib/operation-definitions.ts`
- Create: `inspirations-farm-app/tests/fixtures/task-id-semantics.json`
- Modify: `inspirations-farm-app/tests/task-identity.test.mjs`
- Modify: `inspirations-farm-app/tests/task-operations.test.mjs`
- Modify: `ops/hermes/test_rollover.py`

**Interfaces:**
- `hasTaskIdDefinitionMarker(text: string): boolean` — `/(?<!\S)\^if-/i`，不把 `#^if-` 链接引用算定义。
- `isValidTaskIdDefinition(line: string, taskId: string | null): boolean` — 定义标记为 0 且 `taskId===null`，或恰为 1 且行尾（trimEnd 小写）为 `^if-${taskId}`。
- fixture `tests/fixtures/task-id-semantics.json`：`{ cases: [{ name, line, valid, taskId }] }`，JS 与 Hermes `block()` 共用。

- [ ] **Step 1:** 写 fixture 与 JS/Python 失败测试（覆盖引用、引用+自身 ID、两个定义、畸形定义、同名块引用与定义共存），运行确认红。
- [ ] **Step 2:** 实现共享 helper；`requireTaskText` 改用 `hasTaskIdDefinitionMarker` 拒绝定义标记但允许 `#^if-` 引用；`validateTaskContent` 改用 `isValidTaskIdDefinition`。
- [ ] **Step 3:** 跑 `npm --prefix inspirations-farm-app test`、`python3 -B -m unittest discover -s ops/hermes -v` 绿后提交。

### Task 2: pushIdeaToDaily 任务 ID 与同提交归档

**Files:**
- Modify: `inspirations-farm-app/src/lib/operation-definitions.ts`
- Modify: `inspirations-farm-app/tests/daily-operations.test.mjs`
- Modify: `inspirations-farm-app/tests/task-operations.test.mjs`

**Interfaces:**
- `pushIdeaToDaily.plan` 输出行 `- [ ] [[<ideaId>|<alias>]] ^if-<uuid>`，`result.taskId` 返回该 UUID；`validateTaskContent` 校验推入结果。
- 推入后的任务经 `setTaskDone` 可在同一 `plan` 的 `additions` 中同时写日记与灵感 `status: completed`；重复推入仍抛 `DUPLICATE_IDEA`（409）且不产生 additions。

- [ ] **Step 1:** 写失败测试：推入任务含唯一 ID/sourceIdeaId/保留链接；重复推入 409；推入后 setTaskDone 同提交归档；引用任务与已有定义共存不被拒绝。
- [ ] **Step 2:** 最小实现 `pushIdeaToDaily`、复用校验；`updateDaily` 校验任务内容，避免绕过畸形/重复定义检查。
- [ ] **Step 3:** 跑全量单测/类型/静态/构建，提交并记录 F2 验证输入。

### Task 3: 共享未决操作注册表与提示组件

**Files:**
- Create: `inspirations-farm-app/src/lib/operation-id.ts`
- Create: `inspirations-farm-app/src/lib/pending-operation-registry.ts`
- Create: `inspirations-farm-app/src/lib/use-pending-operations.ts`
- Create: `inspirations-farm-app/src/components/pending-operation-notice.tsx`
- Modify: `inspirations-farm-app/src/lib/api.ts`
- Create: `inspirations-farm-app/tests/pending-operations.test.mjs`
- Modify: `inspirations-farm-app/tests/client-operations-contract.test.mjs`

**Interfaces:**
- `createOperationId(): string` 由 `apiOperation` 与 registry 共用。
- `PendingOperationRegistry.acquire(input): OperationIntent | null` 同步按 `intentKey` 预留；`markPending(intent)`、`release(intent)`、`clear(operationId)`、`isReserved(intentKey)`、`list(): OperationIntent[]`。
- `usePendingOperations()` 返回 `{pendingOperations, acquire, markPending, release, clear, isReserved}`。
- `PendingOperationNotice` 渲染 `role="alert"`、`data-operation-id`、含日期提示与“核对结果”按钮。

- [ ] **Step 1:** 先写 registry 单测（同一 key 二次 acquire 为 null；release 后可重获新 ID；markPending 保留预留；clear 清理；不同 key 独立）并运行红。
- [ ] **Step 2:** 实现上述模块及源码契约测试；不改变现有 API 响应语义。
- [ ] **Step 3:** 跑单测/typecheck/lint/build 绿后提交。

### Task 4: 杂记新增与图片附加的未决绑定

**Files:**
- Modify: `inspirations-farm-app/src/features/jottings/jottings-card.tsx`
- Modify: `inspirations-farm-app/tests/client-operations-contract.test.mjs`
- Create: `inspirations-farm-app/tests/e2e/f3-pending-capture.spec.ts`

**Interfaces:**
- key：`addNote:${date}`、`attach:${date}:${anchorKey}`；首次提交前 `acquire`，结果 `pending_verification` 调 `markPending`；非 pending 调用 `release`。
- 待核对期间对应输入/按钮禁用，`handleAddNote`/`handleAttach` 的同步 `acquire` 守卫阻止重复 Enter/点击；保留草稿（含既有 `date-drafts`）与目标日期。
- `handleVerifyPending(record)`：GET status；仍非 committed 保留记录并提示；committed 时 `clear`，清理匹配草稿、仅当前日期匹配时刷新 `GET /api/daily?date=原日期`；不信任空 result；跨日切走不覆盖当前日期。

- [ ] **Step 1:** 写 E2E 失败用例：409 待核对后重复 Enter 仅 1 POST/1 ID、草稿保留、状态核对先 pending 后 committed 时刷新且清理草稿；断连转 pending；跨日切换保留原日期 pending 与各自草稿；attachImage 待核对不重复上传。
- [ ] **Step 2:** 实现 jottings 的 intent、pending 提示、核对/刷新/草稿保护与按钮禁用。
- [ ] **Step 3:** 跑单测/E2E/typecheck/lint/build 绿后提交。

### Task 5: 全局灵感快速捕获（capture-fab）

**Files:**
- Modify: `inspirations-farm-app/src/components/app-shell/capture-fab.tsx`

**Interfaces:**
- key `capture-inspiration`；`createInspiration` 使用 intent `operationId`；pending 时保留 `content/priority/tags`、禁用输入/提交、显示提示；核对 committed 后清空草稿、关闭抽屉、刷新列表；重复 Ctrl+Enter/点击不产生第二 POST/ID。

- [ ] **Step 1:** 在 `f3-pending-capture.spec.ts` 加移动端用例：409 pending → 草稿保留、重复提交 1 POST/1 ID；status committed → 清理并关闭；核对仍 pending 时保留。
- [ ] **Step 2:** 实现 capture-fab 绑定与核对。
- [ ] **Step 3:** 跑用例与全量检查绿后提交。

### Task 6: 灵感页创建、追加、推送与状态操作的未决绑定

**Files:**
- Modify: `inspirations-farm-app/src/features/inspirations/inspiration-feed.tsx`

**Interfaces:**
- key：`plant-inspiration`、`append:${item.id}`、`push:${item.id}:${viewDate}`、`status:${action}:${item.id}`、`delete:${item.id}`。
- 所有 `apiOperation` 传 `operationId: intent.operationId`；pending 保留对应草稿/目标；项目级 pending 禁用该卡片动作；`PendingOperationNotice` 显示并核对。
- committed 核对：plant/append/status/delete/push 均刷新列表或原目标日期 GET；`duplicate`/空 `result` 不直接当新内容，追加缺 patch 时重新 `fetchItems`。

- [ ] **Step 1:** 写 E2E 失败用例：灵感创建 pending 保留草稿、重复提交 1 POST；追加 pending 保留 appendDrafts 且核对 committed 后刷新列表并清草稿；状态/归档/删除 pending 不丢失/不重复；push pending 保留原 targetDate 核对后按该日期刷新。
- [ ] **Step 2:** 实现 feed 各入口绑定、pending 提示与核对刷新。
- [ ] **Step 3:** 跑全部 E2E 与单测/typecheck/lint/build，提交。

### Task 7: F2/F3 验证记录与完整回归

**Files:**
- Create: `docs/plan/inspirations-farm-v2/2026-12-24-f2-f3-verification.md`
- Finalize: `inspirations-farm-app/tests/e2e/f3-pending-capture.spec.ts`

- [ ] **Step 1:** 运行并记录真实输出：单测、`python3 -B -m unittest discover -s ops/hermes -v`、typecheck、lint、build、完整 Playwright E2E（原有 + F1 + F3）。
- [ ] **Step 2:** 记录基线红灯、修复提交、passed/failed/not-run、R2/R3 边界与未验证项（真实 vault/生产/云端/真机）。
- [ ] **Step 3:** 最终独立复核，修复 Critical/Important 并重跑全量后提交。
