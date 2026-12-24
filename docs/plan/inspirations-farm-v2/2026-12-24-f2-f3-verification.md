# F2 / F3 验证记录（2026-12-24）

本记录只覆盖 [F2/F3 实施计划](2026-12-24-f2-f3-implementation-plan.md) 的 R2 与 R3 修复，不代表完整 V03–V07 或生产环境通过。

## 1. 基线与提交

- 起点：`main@347a129`；计划提交：`58aee98`。
- F2 提交：`4200c54`（引用/定义共享语义）、`c450de9`（灵感推入任务 ID 与校验）。
- F3 提交：`d398e3b`（共享 pending registry/notice）、`6308c12`（杂记新增/图片）、`808dab4`（灵感快速捕获）、`9a4e946`（灵感页创建/追加/推送/状态/删除）、`06d198a`（推送前读取日记失败不发起写操作）。
- 所有测试只使用隔离测试仓库 `inspirations-farm-test-vault`、合成 `page.route` 响应与固定北京时间；未读取真实 vault，未调用模型，未改生产 Hermes/部署。

## 2. R2 / R3 基线红灯

- F2 Task 1（实现前）：`npm --prefix inspirations-farm-app test` 4 failed —— 共享语义 helper 不存在；带 `[[...#^if-<uuid>|alias]]` 引用或无自身定义的 `addTask` 被 `INVALID_TASK_ID`/`INVALID_TASK_TEXT` 拒绝。
- F2 Task 2（实现前）：2 failed —— `pushIdeaToDaily` 无 `result.taskId`/行尾块 ID；`pushIdeaToDaily`/`updateDaily` 未校验畸形定义。
- F3 杂记（实现前）：`f3-pending-capture.spec.ts` 3 failed —— pending 后没有 `原日期 D 结果待确认` 提示（草稿/目标日期未绑定）。
- F3 快速捕获/灵感创建（实现前）：待核对后输入未锁定，重复提交可重新发起。
- 说明：灵感追加/完成用例初次运行时测试夹具的 `seedInspiration` 只查 `content`（服务端已剥离首行标题），导致夹具等待失败；改为同时匹配 `title/content` 后完成断言，不将该夹具失败计作产品红灯。
- Hermes 原有 `test_ordinary_wikilink_to_block_is_not_a_block_definition` 已通过；新增共享 fixture 测试初版误将 `block()` 返回值（含 `^if-` 前缀）期望为裸 UUID，修正断言后 20/20 通过；本次未改 Hermes 生产逻辑。

## 3. 回归矩阵（实际结果）

### R2（任务身份）

| 场景 | 测试 | 结果 |
|---|---|---|
| 仅链接引用（无自身定义） | `tests/task-identity.test.mjs` 共享 fixture `reference-only`；`task-operations` addTask 引用任务 | 通过 |
| 链接引用 + 行尾自身定义 | 共享 fixture `reference-and-own-definition`；addTask 保留引用与自身 ID | 通过 |
| 同文件引用复用已有定义 ID | `task-operations` addTask 允许引用不触发重复定义 | 通过 |
| 两个定义 / 畸形定义 | 共享 fixture `two-definitions`/`malformed-definition`；`INVALID_TASK_ID` | 通过（拒绝） |
| 新建任务文本含块引用 | `task-operations` addTask text 允许 `[[...#^if-...|alias]]`，仍生成末尾自身 ID | 通过 |
| 灵感推入任务统一赋 ID | `daily-operations` `pushIdeaToDaily` 生成 UUID、`result.taskId`、保留 wiki 链接 | 通过 |
| 重复推入零新增 | `daily-operations` 同链接再推入抛 `DUPLICATE_IDEA`(409)，不产生 additions | 通过 |
| 推入后勾选与同提交归档 | `daily-operations` 推入任务 `setTaskDone` 同一 plan 写日记 done + 灵感 `status: completed` | 通过 |
| Hermes 共享语义 | `ops/hermes/test_rollover.py` 读取同一 `tests/fixtures/task-id-semantics.json` | 通过 |

### R3（未决操作与草稿保护）

| 场景 | 测试 | 结果 |
|---|---|---|
| 杂记 409 pending + 重复 Enter + 核对先 pending 后 committed | `R3 杂记待核对绑定原 ID 与草稿，确认后刷新原日期` | 通过：1 POST/1 operationId，草稿保留，确认后清草稿并按原日期 GET 刷新 |
| 杂记断连 | `R3 杂记断连保留原 ID 与草稿且不自动重发` | 通过：断连转为 pending，草稿与 ID 保留，不自动重发 |
| 杂记跨日 | `R3 杂记待核对跨日保留原日期且不覆盖新日草稿` | 通过：原日 pending 提示/草稿保留，新日草稿独立，确认旧日不覆盖新日 |
| 图片附加 pending | `R3 图片附加待核对保留目标且不重复上传` | 通过：目标锚点/ID 保留，重复点击 1 POST，确认后按日期刷新 |
| 全局灵感快速捕获 | `R3 灵感快速捕获待核对保留草稿且重复提交不换 ID` | 通过：移动端抽屉内 pending 保留草稿，重复 Ctrl+Enter 1 POST，确认后清理并关闭 |
| 灵感页创建 | `R3 灵感页创建待核对保留草稿且确认后刷新` | 通过：保留草稿/ID，确认后清空并刷新列表 |
| 灵感追加 | `R3 灵感追加待核对保留草稿且确认后刷新补丁` | 通过：保留 appendDrafts/ID，确认后刷新补丁并关闭输入 |
| 灵感完成 | `R3 灵感完成待核对保留条目且确认后刷新列表` | 通过：pending 条目保留且动作锁定，确认后按列表刷新移除 |
| 灵感推送今日 | `R3 推送灵感待核对保留原目标日期且确认后刷新该日` | 通过：pending 绑定原 `targetDate/operationId/baseRevision`，确认后按原日期 GET 并派发事件 |
| 推送前读取日记失败 | `R3 推送前读取日记失败不发起写操作且不产生未决记录` | 通过：读取今日日程失败时零写请求、不创建 pending、可重试 |
| 灵感永久删除 | `R3 永久删除待核对保留条目且确认后刷新列表` | 通过：pending 保留条目，关闭确认框以免遮挡核对，确认后刷新列表移除 |
| 重放/自动重建边界 | 所有入口未自动重放、未换 operationId；确认只走 GET `/api/operations/{id}` | 通过（合成） |

## 4. 实际验证命令与结果

```bash
npm --prefix inspirations-farm-app test
python3 -B -m unittest discover -s ops/hermes -v
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
NEXT_TELEMETRY_DISABLED=1 npm --prefix inspirations-farm-app run build
npm --prefix inspirations-farm-app run test:recovery
cd inspirations-farm-app && set -a && source ../.env.test.local && set +a && npx playwright test --reporter=list
```

实际结果：

- `npm test`：**232 tests / 232 pass / 0 fail**
- Hermes：**20 tests / 20 pass**
- `typecheck`、`lint`、`build`：exit 0
- `test:recovery`：`recovery-drill: passed (tasks=2, notes=1, media=1, files=4)`
- 完整 E2E：**35 passed (5.5m)** —— 原有 10 条 + F1 14 条 + F3 新增 11 条全部通过；F2 无独立浏览器 E2E（由 operation plan 与共享 fixture 覆盖）。
- 测试稳定性处理：
  - 首次全量运行有 2 条既有/旧测试抖动：`R1 旧日恢复提示可直接丢弃且不打开计时器`（页面自动恢复专注弹层后点击切换被遮挡）改为待初始弹层结束后再注入待丢弃存储；`render-regression` 因隔离测试仓库累积的 F3 合成灵感超过 30 条、默认仅前 30 条未虚拟化展示，改为先搜索 `Render fixture` 再断言（测试夹具问题，不改变产品行为）。
  - 推送前读取日记 503 的用例先真实跑红（`读取今日日程失败` 提示不存在且会继续发起写请求），修复后转绿；常规全量复跑 35/35 通过。

## 5. 主要文件

- F2：`src/lib/markdown-utils.ts`、`src/lib/operation-definitions.ts`、`tests/fixtures/task-id-semantics.json`、`tests/task-identity.test.mjs`、`tests/task-operations.test.mjs`、`tests/daily-operations.test.mjs`、`ops/hermes/test_rollover.py`。
- F3：`src/lib/operation-id.ts`、`src/lib/pending-operation-registry.ts`、`src/lib/use-pending-operations.ts`、`src/components/pending-operation-notice.tsx`、`src/lib/api.ts`、`src/features/jottings/jottings-card.tsx`、`src/components/app-shell/capture-fab.tsx`、`src/features/inspirations/inspiration-feed.tsx`、`tests/pending-operations.test.mjs`、`tests/client-operations-contract.test.mjs`、`tests/client-task-ui-contract.test.mjs`、`tests/e2e/f3-pending-capture.spec.ts`。

## 6. 未运行 / 未验证（not-run）

- 真实 Obsidian vault 读写、真实日记/灵感内容：not-run。
- 生产 Vercel 部署/回滚、生产 Hermes 07:30 任务、真实飞书通知：not-run。
- 真实手机/多标签页人工体验、云备份/恢复、生产数据库/媒体/授权恢复：not-run（F1 已验证的合成恢复脚本保持通过）。
- O1 受信设备离线缓存与页面重开后 pending 恢复：not-run；F3 按计划只在当前浏览器会话内存保留 pending/草稿，不新增明文正文持久化。
- R2 没有单独的浏览器 E2E；R3 仅在隔离仓库与合成响应下验证，不替代生产验收。
- `progress.txt` / `lessons.md` 未修改。
