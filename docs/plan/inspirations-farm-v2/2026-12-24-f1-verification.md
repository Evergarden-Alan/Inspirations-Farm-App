# F1｜R1 跨日与日期绑定修复验证记录（2026-12-24）

本记录只覆盖 [F1 实施计划](2026-12-24-f1-implementation-plan.md) 的 R1 修复，不表示 R2/R3、A1、B1、Core-0 或生产环境已通过。

## 1. 基线与实施范围

- 原始复核基线：`main@bff18eb`；开始前按用户要求先提交当前工作区为 `274678f`（含前序计划文档、B1a 与部分 Task 1 文件），随后在 `main` 上完成 F1，未推送远端。
- F1 实现提交：
  - `09c9f93` Task 1：服务端单次逻辑日与 `DaySnapshot` 契约；
  - `f47ba21` Task 2：`DailyDashboard` 显式快照状态机、读取失败与旧请求隔离；
  - `f1fc933` Task 3：按日期隔离任务草稿/子任务编辑态与待核对操作；
  - `d168ab7` Task 4：旧日专注恢复与跨日保存边界；
  - `82867e7` Task 5：补充浏览器回归用例与本验证记录；
  - `83bc2dc` 最终独立复核修复：补齐待核对专注确认、空白新日返回、旧版专注按日期迁移、同日快照更新竞态、过期菜单/错误清理与日期边界守卫，并扩展回归。
- 仅修改 `inspirations-farm-app` 的日期/快照/首页仪表盘与相关测试；未改生产 Hermes、真实 Obsidian vault、模型调用、依赖、数据库或后台 API。`focus-timer.tsx` 无需改动，保存回调仍使用计时器状态自带的 `date`。
- 实施说明（台账 ruling）：
  - 基线检查点 `274678f` 已带入部分 Task 1 文件；补齐契约测试并临时加入 `initialSnapshot` 适配以保持 typecheck/lint/build 通过，Task 2 重写状态机时已替换。
  - 旧的源码契约断言（`logical-day-contract`、`read-only-pages`、`client-operations-contract`、`client-task-ui-contract`）随新契约更新；未削弱原有“无旧整篇 updateDaily”“认证先于 loader”“GET 不触发写入”等约束。

## 2. R1 基线红灯（实现前实测）

在 Task 1 完成、Task 2 尚未实施的状态（`09c9f93`）运行：

```bash
cd inspirations-farm-app
set -a; source ../.env.test.local; set +a
npx playwright test tests/e2e/f1-cross-day.spec.ts -g "R1" --reporter=list
```

实际失败（2 failed）：

- `R1 切日 503 时隐藏旧任务且零写请求`：切到 `nextDay` 返回 503 后，旧任务 `actual-D-*` 仍可见（`toHaveCount(0)` 期望 0，实际 1）。
- `R1 切日成功不把旧草稿带到新日`：切日成功后新日输入框值为 `"draft-for-D"`（期望空字符串）。

同时 Task 2 契约测试在实现前失败（`daily dashboard uses explicit DaySnapshot states and guards stale async work`）；Task 3 的草稿返回与旧日 pending 保留、Task 4 的旧日专注恢复测试也分别先跑出红灯后再实现。全部浏览器测试只使用隔离测试仓库 `inspirations-farm-test-vault`、合成 `page.route` 响应与固定北京时间，不读取真实 vault，不打印 PAT/会话。

## 3. R1 回归矩阵结果（真实浏览器）

命令：

```bash
cd inspirations-farm-app
set -a; source ../.env.test.local; set +a
npx playwright test --reporter=list
```

实际结果：**24 passed (2.6m)** —— 其中 F1/R1 新增 14 条，原有 S3/S4 10 条回归全部通过。最终复核修复后重新运行该命令仍为 24 passed。

| 用例 | 测试名称 | 结果 |
|---|---|---|
| R1-未点击 | `R1 未点击切换时保持原日期并写入原日` | 通过：跨过 04:00 不自动切 `viewDate`，旧草稿仍在，写请求 `targetDate=D`，未请求 D+1 快照 |
| R1-切日成功 | `R1 切日成功不把旧草稿带到新日` | 通过：旧任务/旧草稿不进入新日，新日写请求 `targetDate=D+1` 且 `baseRevision` 来自新日快照 |
| R1-切日 503 | `R1 切日 503 时隐藏旧任务且零写请求` | 通过：显示“读取失败/重试/返回 D”，无旧任务与输入，零 `/api/operations` 请求 |
| R1-晚到旧响应 | `R1 旧日延迟写回不覆盖新日快照` | 通过：旧日延迟提交写回不覆盖已加载的新日快照 |
| R1-草稿隔离 | `R1 草稿与子任务按日期隔离并在返回原日恢复`、`R1 新日草稿独立保存且返回后不被原日草稿覆盖` | 通过：按日期恢复主任务/子任务草稿，子任务定位符用原日快照重新解析 |
| R1-待核对 | `R1 待核对操作按日期归属且不覆盖当前新日快照` | 通过：D 与 D+1 pending 分别显示并按 `operationId` 核对；核对使用同 ID，无重发/新 ID；旧日 committed 只移除记录不覆盖当前新日快照 |
| R1-旧日专注 | `R1 旧日专注会话跨日保留并按原日期保存` | 通过：切日至 D+1（先 503 后成功）期间专注会话/弹层保留，恢复提示标注原日期；保存请求 `targetDate=D`、`baseRevision` 为 D 日快照，不覆盖 D+1 视图，成功后清理对应 session |
| R1-空白新日返回 | `R1 切到空白新日时提供返回原日` | 通过：新日 `missing` 快照保留创建入口与“返回 D”，可返回并恢复 D 日任务 |
| R1-待核对专注确认 | `R1 待核对的专注保存确认后清理对应会话`、`R1 旧日待核对专注确认不覆盖当前新日` | 通过：pending 专注保存核对为 committed 后按 sessionId 清理存储/计时器，旧日确认不请求也不覆盖当前新日 |
| R1-保存竞态 | `R1 保存途中同日快照更新不误报失败` | 通过：请求期间收到同日新快照仍确认保存成功，不把已提交结果报成失败，也不覆盖新快照 |
| R1-恢复提示操作 | `R1 旧日恢复提示可直接丢弃且不打开计时器` | 通过：恢复提示可直接丢弃对应旧日会话，不自动打开计时器 |
| R1-过期菜单 | `R1 冲突重载后旧删除确认不绑定到其他任务` | 通过：冲突重载后旧删除确认关闭，不绑定到重排后的其他任务，旧错误提示清除 |
| R2/R3 边界 | 不在 F1 范围 | not-run；未声称通过 |

**最终独立复核修复（`83bc2dc`）：** 修复“待核对的专注保存确认后未清理对应会话/被误报失败”、“保存途中同日快照更新被误报失败”、空白新日缺少返回入口、旧版专注用错日期任务迁移、旧日专注会话无日期守卫、丢弃/保存后残留内存计时器、保存期间恢复按钮未禁用、快照提交后过期删除确认/菜单按数组下标重绑以及成功加载后陈旧错误未清除。对应新增用例见上表及 `tests/focus-migration.test.mjs` 的旧版迁移日期守卫测试；两处代次/错误路径在修复前均已实际跑红（待核对专注两项与保存竞态测试先失败于 `farm_focus_timer` 未清理或保存误报，删除确认重绑测试先失败于旧确认仍存在）。

## 4. 单元、契约、类型、静态与构建验证

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
NEXT_TELEMETRY_DISABLED=1 npm --prefix inspirations-farm-app run build
npm --prefix inspirations-farm-app run test:recovery
```

实际结果：

- `npm test`：**222 tests / 222 pass / 0 fail**（含新增 `day-snapshot`、`request-date-contract`、焦点跨日恢复、旧版焦点按日期迁移与契约更新）。
- `typecheck`：exit 0。
- `lint`：exit 0。
- `build`：exit 0；`/`、`/jottings`、`/inspirations`、登录与 API 路由均为动态路由。
- `test:recovery`：`recovery-drill: passed (tasks=2, notes=1, media=1, files=4)`。

## 5. 主要行为与文件

- 服务端每次 RSC 请求只解析一次逻辑日：`src/lib/request-date.ts`、`src/lib/day-snapshot.ts`、`src/lib/data.ts`、`src/lib/dashboard-loader.ts`、`src/app/(workspace)/page.tsx`、`src/components/app-shell/workspace-shell.tsx`、`src/components/app-shell/logical-day-provider.tsx`。
- `DailyDashboard` 状态机：`loading/missing/ready/error` 四态快照、`previousReadyDate` 返回原日（含空白新日与读取失败）、请求代次 `gateRef/snapshotEpochRef`、旧日期响应/错误隔离、`publishDaily` 校验、按日期草稿 `draftsByDate`、待核对列表 `pendingOperations`、旧日专注恢复与保存、快照提交清理瞬态菜单/确认并清理陈旧绑定错误。
- 旧日专注与旧版迁移：`src/lib/focus-timer-state.ts` 的 `readFocusTimerStorage(tasks, expectedDate)` 仅在存储日期与预期日期一致时用任务候选迁移；`DailyDashboard` 的专注状态所有者/高亮/保护/保存均绑定 `timer.date`，确认、丢弃或保存后清理匹配的会话与恢复提示。
- 测试：`tests/day-snapshot.test.mjs`、`tests/request-date-contract.test.mjs`、`tests/focus-migration.test.mjs`、`tests/focus-tab-contract.test.mjs`、`tests/client-task-ui-contract.test.mjs`、`tests/client-operations-contract.test.mjs`、`tests/e2e/f1-cross-day.spec.ts`。

## 6. 未运行 / 未验证项（not-run）

- 真实 Obsidian vault 读取或写入、真实日记内容校验：not-run（禁止）。
- 生产 Vercel 部署/回滚、生产环境变量、生产域名与 Web Analytics：not-run。
- 生产 Hermes 晨间 rollover / 07:30 定时任务、生产 `seen_jobs.json` 或飞书通知：not-run。
- 真实手机/多标签页人工体验、云备份/生产恢复演练：not-run。
- R2/R3（任务 ID 统一、快速捕获未决操作）、F2、F3、A1 首页重构、B1b/B1c/B2、C 系列、O1/M1：未实施、未验证。
- `progress.txt` / `lessons.md` 按本阶段计划未改动。

本记录仅证明上述本机隔离回归与静态/构建检查结果，不等于生产可用或生产验收通过。
