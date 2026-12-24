# 2026-12-24｜A1b（全局文字捕获与未决操作连续性）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-24；A1b（B0–B3）；V09.7/V09.9；基线 `813d15a`（A1a 已提交），A1b 工作区未提交。
- 环境、样例版本、设备与浏览器：Linux；Node `v26.15.1`；npm `12.2.3`；Next.js 16.5.0；Chromium 159.0.8154.6；E2E 生产构建 `next build && next start`；隔离测试 vault `inspirations-farm-test-vault`；mock Upstash `3101`；GitHub 录制代理 `3102`；仅使用合成日记、合成响应与固定北京时间。
- 实际命令或手动步骤、预期、实际、passed / failed / not-run：

| 检查 | 命令/动作 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| 单元与契约测试 | `npm test` | 全部通过 | 256 tests，256 pass / 0 fail | passed |
| TypeScript | `npm run typecheck` | 退出 0 | 退出 0 | passed |
| ESLint | `npm run lint` | 退出 0 | 退出 0 | passed |
| 生产构建 | `npm run build` | 成功 | 成功 | passed |
| 隔离恢复演练 | `npm run test:recovery` | 合成 vault 可恢复 | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| Hermes rollover 测试 | `python3 -B -m unittest discover -s ops/hermes -v` | 全部通过 | 20/20 OK | passed |
| 隔离 E2E 全量 | `npx playwright test --reporter=list` | 全部通过 | 48 passed (3.2m)，另加键盘/焦点用例 1 passed | passed |
| F3 待核对回归 | `npx playwright test tests/e2e/f3-pending-capture.spec.ts` | 全部通过 | 13 passed (1.5m) | passed |
| A1b 捕获回归 | `npx playwright test tests/e2e/a1b-capture.spec.ts` | 全部通过 | 6 passed | passed |

## B0–B3 与 V09.7/.9

| 验收点 | 证据 | 结果 |
|---|---|---|
| B0 N1 同文档路由保留原意图与锁 | `PendingOperationRegistry` 新增 `subscribe`、引用稳定的 `getSnapshot`、`sending/pending` 阶段与 `owner`；`PendingProvider` 在 `LogicalDayProvider` 内、覆盖页面/导航/捕获；`PendingRouteNotice` 在非原页提供单一核对入口；`f3-pending-capture.spec.ts` N1 用例使用移动端 `<Link>` 同文档离开再返回，原草稿保留、输入禁用、重复 Enter 零新增 POST；`pending-operations.test.mjs` 覆盖即时可见、订阅者卸载后保留、快照引用稳定、清理后 `markPending` 不复活 | passed（合成） |
| B1 N2 写入前必须有明确快照 | 新增 `captureTarget` 与 `tests/capture-target.test.mjs`；`loadJottingsWorkspace` 返回 `DaySnapshot`；`JottingsCard` 用 `responseToDaySnapshot` 区分 loading/error/missing/ready；`N2 预读 503` 用例断言读取失败提示、可编辑草稿、保存按钮禁用、Enter 零写入、零未决记录；重新读取后可恢复保存 | passed（合成） |
| B2 共用文字捕获控制器 | 新增 `src/features/capture/use-text-capture.tsx` 与 `capture-sheet.tsx`；唯一抽屉实例在 `WorkspaceShell`，页头桌面按钮与移动 FAB 共用同一控制器与回焦目标；默认「杂记」，可切「灵感」且原文不丢，灵感显示优先级/标签与「不加入日程」；提交冻结草稿版本/目的地/目标日/操作 ID；版本冲突释放锁并保留草稿；关闭有草稿要求确认放弃/继续编辑；`a1b-capture.spec.ts` 6 条覆盖默认切换、跨页待核对保留并单次提交、冲突、放弃确认、读取失败重试、Enter/Ctrl+Enter/IME 与焦点恢复 | passed（合成） |
| V09.7 捕获默认、切换、409 待核对、断网 | F3 13 条 + A1b 6 条覆盖同页/同文档/跨页、失败读取、冲突、待核对核对原 ID、重复提交不换 ID、成功仅清理对应草稿；实际请求数由用例内数组断言 | passed（合成） |
| V09.9 移动/桌面/键盘/焦点基线 | 抽屉使用 `role="dialog"`、标题/输入标签/关闭/Escape/放弃确认，键盘测试验证普通 Enter 换行、组合 Enter 不提交、Ctrl+Enter 提交并回焦；390/360 与鸿蒙真机、软键盘、大字号/放大、读屏未实测 | 部分 passed；真机 not-run |

## 基线与失败再通过证据

- 在 B0 先追加 `pending-operations.test.mjs` 共享订阅用例，初始失败为 `store.subscribe is not a function` / `store.getSnapshot is not a function`，实现后 5/5 通过。
- 在 B1 先写 `tests/capture-target.test.mjs`，初始因 `capture-target.ts` 不存在失败，实现后 2/2 通过；N2 E2E 在实现前暴露读取失败仍可写路径，修复 `fetchNotes`/`captureTarget` 守卫后通过。
- B2 先写 `a1b-capture.spec.ts` 默认切换用例，接入共享抽屉后通过与 F3 原用例一起通过。
- 既有 F3 用例按计划改为先切「灵感」再提交；旧「灵感快速捕获」用例改为使用新「记一笔」入口并保留核对/重复点击/草稿断言。
- 实际请求数：N1/N2 重复 Enter 均断言只有一个 POST 或零 POST；A1b 跨页待核对用例断言 `bodies.length === 1`、核对仅 GET 原 operationId。

## 未运行项与剩余风险

- 鸿蒙真机、软键盘、中文输入法真实候选确认、320/360 宽度与大字号/放大/读屏未运行；仅自动化键盘事件与 390/桌面布局基线。
- `farm_draft:` 旧草稿、整页刷新/关闭/跨设备恢复不承诺；共享 registry 仅当前工作区文档内存，未实现 O1 长期离线重放。
- 真实 Vercel/生产配置、真实远端 vault、A1c 规则/固定时间轴与 Core 未改动。

## 回退与恢复证据

- 可回退共享捕获抽屉与 `pending-provider` 接入，保留 N1/N2 保护、F1–F3 修复、原三路由与既有写路径；本轮未改生产或清理远端。

## 下一步

- 用户确认后提交/推送 A1b 工作区改动；A1c、Core 与真机测试需另行批准，不宣称完整 V09。
