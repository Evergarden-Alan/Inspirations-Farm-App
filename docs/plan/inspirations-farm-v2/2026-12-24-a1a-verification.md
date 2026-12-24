# 2026-12-24｜A1a（今日工作台、一个下一步与 D 外观）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-24；A1a（A0–A4）；V09.1/.4/.5/.8 与 D 外观；分支 `main`，执行起点 `30b7787`，本地提交 `c024fbb`、`a57ce37`、`fde461e`；工作区另有本记录相关但未提交的测试/边界修正（`f1-cross-day.spec.ts`、`tasks.spec.ts`、`daily-dashboard.tsx`、`operation-definitions.ts`、`a1a-today.spec.ts`）。
- 环境、样例版本、设备与浏览器：Linux；Node `v26.15.1`；npm `12.2.3`；Next.js 16.5.0；Chromium 159.0.8154.6；E2E 生产构建 `next build && next start`；隔离测试 vault `inspirations-farm-test-vault`；mock Upstash `3101`；GitHub 录制代理 `3102`；全部使用合成日记、合成响应与固定北京时间。
- 实际命令或手动步骤、预期、实际、passed / failed / not-run：

| 检查 | 命令/动作 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| 单元与契约测试 | `npm test` | 全部通过 | 252 tests，252 pass / 0 fail | passed |
| TypeScript | `npm run typecheck` | 退出 0 | 退出 0 | passed |
| ESLint | `npm run lint` | 退出 0 | 退出 0 | passed |
| 生产构建 | `npm run build` | 成功 | 成功 | passed |
| 隔离恢复演练 | `npm run test:recovery` | 合成 vault 可恢复 | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| Hermes rollover 测试 | `python3 -B -m unittest discover -s ops/hermes -v` | 全部通过 | 20/20 OK | passed |
| 隔离 E2E 全量 | `npx playwright test --reporter=list` | 全部通过 | 41 passed (2.5m) | passed |
| F1 跨日回归 | `npx playwright test tests/e2e/f1-cross-day.spec.ts` | 全部通过 | 15 passed (20.3s) | passed |
| A1a 浏览器回归 | `npx playwright test tests/e2e/a1a-today.spec.ts` | 全部通过 | 5 passed (9.9s) | passed |
| 行版本复核 | 点击任务行时同时验证 `sha` 与 `locator`（`daily-dashboard.tsx`），版本变化时重新读取而不提交旧行 | 不提交过期行 | 已实现；F1 冲突重载回归通过 | passed |

## V09 分项与 D 外观

| 验收点 | 证据 | 结果 |
|---|---|---|
| V09.1 多区同名与计数、原定位 | `tests/e2e/a1a-today.spec.ts` V09.1：近期/总结同名不渲染可写入口；只计数当日日程叶子（0/1）；点区内同名只发一次 `setTaskDone`，检查 `targetDate`、`baseRevision`、`taskId`、原行号；`today-projection.test.mjs` 覆盖围栏、伪标题、CRLF、跨区父子、重复 ID；标题缺失显示只读提示 | passed（合成） |
| V09.4 下一步与暂缓 | 同文件 V09.4：p1 同优先级按行号稳定排序；换一个不改优先级；稍后/取消暂缓；`/api/today/extras` 与模型请求均为零 | passed（合成） |
| V09.5 跨日隔离 | 同文件 V09.4/.8 用例与 F1 15 条回归：切到 503 新日时旧日任务隐藏；原草稿/待核对/专注恢复绑定原日；D+1 成功不覆盖原日 | passed（合成） |
| V09.8 无 extras/模型依赖 | 上述用例记录请求列表并对 `/api/today/extras`、`/api/ai`、`/api/model` 断言零请求；主日记不依赖后台 | passed（合成） |
| D-T1 定时边界 | `tests/theme-boot.test.mjs` 覆盖 17:59/18:00/23:59/00:00/05:59/06:00；`theme-schedule.test.mjs` 覆盖起含止不含、同日区间、非法/损坏值 | passed |
| D-T2/D-T3 手动与自定义时段 | `a1a-today.spec.ts` D 外观用例：手动浅色跨夜保持；自定义时段保存 `farm:theme-hours:v1`；相同起止报错且不覆盖；应用时段并切回自动 | passed（合成） |
| D-T4 不改业务状态 | 同用例断言外观切换期间 `operationBodies` 为空；专注中切换不影响会话（F1 旧日专注保存回归通过） | passed（合成） |
| 截图 | `a1a-desktop-light.png`、`a1a-desktop-dark.png`、`a1a-mobile-light.png`、`a1a-mobile-dark.png`（D 外观预检） | passed（预检截图） |
| 键盘输入与中文候选 | `daily-dashboard.tsx` 中新增任务/子任务回车处理加入 `isComposing` 守卫；未运行真实输入法真机 | 部分 passed（代码/测试未模拟真实 IME） |
| 真机、320/360 宽度与大字号 | 仅桌面 1280 与移动 390 截图预检；320/360 与鸿蒙真机未运行 | not-run |

## 基线与失败再通过证据

- 起始 `30b7787` 工作区保存后，按 17-a1a 计划在 A0 增加旧日继续回归，A1 建立 `today-projection` 与 `daily-sections`，先跑 `tests/today-projection.test.mjs` 形成红灯再实现后通过（252 单元全绿）。
- A2 在 `tests/task-operations.test.mjs` 追加区外任务拒绝用例；实现 `requireScheduleSection`/`requireTaskInSection`/`requireSubtreeInSchedule` 与内容变更前置校验后通过。
- A3 先跑 `tests/next-action.test.mjs tests/theme-schedule.test.mjs` 红灯再实现，随后通过；D 外观截图与 `a1a-today.spec.ts` 先失败后接入 UI 通过。
- 本轮修复测试运行中暴露的既有测试夹具问题：隔离测试仓库 `Journal/Daily/2026-12-24.md` 被早期 A1a 截图预置覆盖（缺 `# 当日日程`），导致 `tasks.spec.ts`/`logical-day.spec.ts` 失败；恢复测试 vault 合成日记后通过，未清理/改写任何远端历史，未改真实 vault。F1 E2E 因该预置改为 route 合成响应并保持全部 15 条回归；`tasks.spec.ts` 适配已完成折叠区。
- 实际请求数：A1a 用例断言跨日/外观路径 `POST /api/operations` 为 0（开始专注不发 `setTaskDone`）；V09.1 单次勾选恰好 1 次 `setTaskDone`；F1 回归按原断言记录目标日期/请求数。

## 未运行项与剩余风险

- 真实鸿蒙/手机浏览器、320/360 宽度、大字号、软键盘、中文输入法候选确认的真实交互。
- 真机/多标签页、后台恢复、真实网络延迟与弱网；Vercel/生产配置未触碰。
- V09.7（捕获待核对跨路由）、V09.9 全量移动端与 V09.2/.3/.6（A1b/A1c）不属于 A1a，未运行。
- A1b 入口边界 N1/N2 未在本轮开放；未修改 `personal-core/`、Hermes 或真实日记。

## 回退与恢复证据

- 工作区未提交改动可通过 Git 还原；已提交的 A1a 展示层可按提交回退到 `30b7787`，保留 F1–F3、`^if-` ID、未决操作与写路径。
- 测试 vault 恢复后重新运行 41 条 E2E 全绿；恢复演练 `test:recovery` 通过。

## 下一步

- 用户确认后再提交/推送本轮工作区改动；A1b 需按 18 计划另行批准，不宣称完整 V09。
