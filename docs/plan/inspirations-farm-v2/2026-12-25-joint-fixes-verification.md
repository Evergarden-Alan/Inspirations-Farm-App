# 联合复核问题修复验证记录（V2-R 第一次联合工程收口）

> 2026-12-25 · 基线 `main@45c41dc` 后连续实施 R1–R4（均本地提交，未推送）。SQLite 保持 v5，未新增表或字段，未改变正式 API 合同，未删除私人数据，未扩大外部权限。Codex 原始复核报告与独立探针未修改、未跳过、未削弱。

## 1. 提交

- `57b8c82` `fix(r1)` 科研草稿、并发保护、明确拒绝与冲突核对
- `4b00e6c` `fix(r2)` 日程事务内投影校验、日历预览与固定安排交互
- `f1dbb10` `fix(r3)` 跨分区未决提示、快照与今日零请求
- `c697f2c` `fix(r4)` 科研体验、中文化、配置校验与验证债务
- `2714f63` `test(a1c)` A1c 启用态与三域联合浏览器测试（纯本地替身）

## 2. 独立复现脚本（原始文件未改动）

| 检查 | 命令（仓库根） | 实测 |
|---|---|---|
| 固定日程 J 组 S1–S5 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/joint-review/schedule.py` | 基线 4 failures / 1 error → 修复后 **5/5 OK** |
| 联合浏览器 J1–J7 + K1–K3 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/joint-review/run.py` | 基线 J1–J7 7 failed、K2/K3 failed、K1 passed → 修复后 **10/10 passed（J 7/7，K 3/3）** |
| 第二轮历史脚本 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-round2-review.py -v` | **14/14 OK** |
| 第三轮历史脚本 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-round3-entry.py -v` | **5/5 OK** |
| 第四轮历史脚本 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-round4-entry.py -v` | **11/11 OK** |

`run.py` 导出的是 HEAD 提交副本，最后一次结果对应 `2714f63`。

## 3. 正式失败回归与修复证据

### R1 科研草稿与并发（提交 `57b8c82`）

- 新增/扩充正式回归：`tests/research-drafts.test.mjs`（3）、`tests/research-draft-store.test.mjs`（2）、`tests/research-pending.test.mjs`（+1）、`tests/research-routes.test.mjs`（+1，保留 SNAPSHOT_CHANGED 与 400/413/写关闭码）。
- 草稿提升到工作区内存 `ResearchDraftStore`（按 `wid:vid:step` 隔离，含清空文本意图、原文与 baseRevision）；离开/后退/切阶段/切版本后保留，未使用 localStorage；`beforeunload` 在脏稿或未决写入时警告；退出登录清空。
- 保存回执只清理与提交文本完全一致的草稿；延迟回执期间的新编辑保留；`保存并继续` 第二步使用已核回执 revision，迟到响应不再把用户拉回旧视图；保留已有 locator。
- 明确拒绝（409 冲突、400、413、写关闭）释放目标并展示本地/远端对比与“采用远端/用本地重新保存”；只有网络失败/503 不明结果登记 pending 并锁目标；每个目标独立显示与核对，新增“按原编号重放”（仅确认后显式触发）；已解决记录清除笔记正文；完成事件后清理注册表。
- 详情请求携带列表快照；客户端保留 `SNAPSHOT_CHANGED` 并先重读列表再带新快照刷新；陈旧列表写按钮禁用；关联视图先选主题/问题再筛选，对象分页拉全并显示失败重试；临时读取切换零写入，仅“仅此篇记住读法/恢复默认”发 `setMode`，只读模式仍可临时切换。

### R2 固定日程与 Core 一致性（提交 `4b00e6c`）

- 新增 `personal-core/tests/test_schedule_joint_fixes.py`（12 项，含 S1–S5、WSGI 400 无提交/无回执/可重试、投影上限事务回滚、注入故障回滚、跨日重放、未来版本冲突、受影响例外确认、override→cancel→restore）。
- S5：规则标题拒绝控制字符；最终日投影校验（含 128 行上限与 `today.validate`）在同一写事务提交前用同一连接执行，失败整体回滚；删除提交后的 `read_day` 判定。WSGI 返回 400 后 receipt 404 `pending_verification`、无三表变更。
- 预览按上海日历日列出 7 天并去重跨午夜实例；disable 预览不再 KeyError 且零写；取消/调整不存在的节点、历史或已开始节点均拒绝且不增修订；未来版本返回 `FUTURE_VERSION_EXISTS`；停用/修订列出受影响例外并要求 `confirmAffected`。
- Web：编辑弹层通过 portal 移出 inert 主区并复用稳定焦点 refs；预览载荷冻结为签名，编辑即失效需重预览；确认使用预览返回的 `baseRevision`；停用管理使用当前修订；管理读/预览/回执行走读令牌，仅写需写能力；`/api/schedule-operations` 支持写范围核对；工作区 `SchedulePendingRegistry` + 顶部提示支持跨路由核对与按原编号重试。
- 缺日记时展示固定安排与显式建日记按钮（不自动建）；主卡优先当前/重叠/临近固定安排；支持当次调整、当次取消、恢复这一次与停用预览。
- 既有测试时钟调整到事件开始前；补充真正历史拒绝断言，保留重放与旧库断言。

### R3 跨分区协作（提交 `f1dbb10` + R1 内交互修复）

- `feed-pending-notice` 不再按 `/discover` 整条路径隐藏，仅在岗位分区实际挂载时隐藏；切到科研时仍显示核对入口；`tests/research-navigation.test.mjs` 增加纯函数断言。
- `research-navigation.spec.ts` 在首次导航前监听请求，证明今日零 `/api/research` 请求。
- 详情快照变更先重读列表并携带新快照刷新；列表在刷新/失败/陈旧时禁用修改入口；返回列表恢复滚动位置与触发元素焦点。
- R1 已覆盖临时读法零写、关联对象 oid/分页/失败处理与只读可切换。

### R4 体验与验证补齐（提交 `c697f2c`、`2714f63`）

- `research-labels.ts` 将 `preprint/abstract/explore/light` 等内部枚举中文化；来源按唯一来源汇总并区分批次数（如 `3 个来源（4 批）`），本页/总数分开显示；卡片仅在已有导读片段或明确推荐原因时展示依据，不虚构摘要。
- 侧栏显示本页真实精读书签（标题+阶段）和关注配置摘要（方向数、生效数、比例、每期条数），`direct` 为 0 时明确提示“只在资料库匹配”。
- 偏好：`parseTerms` 不再截断，超过 12 词、标签/词长度、控制字符、条目数、配置 UTF-8 大小均在保存前报错；保存前展示未启用直接关注的提示；进入设置时清空旧配置再读取，请求代次防过期回包覆盖。
- 阅读笔记预览按阶段区分已保存/未保存草稿，处理多个阶段草稿，显示版本与定位/来源。
- 修复研究升级测试 `connect_tmp` 未关闭连接导致的 SQLite ResourceWarning（`-W error::ResourceWarning` 下 Core 265/265 通过）；清理全部 lint 警告（0 error / 0 warning）。
- 科研隔离 e2e：配置显式提供本地仓库替身（`tests/support/local-vault-stub.mjs`，不转发网络）；视觉用例通过真实外观入口切明暗；覆盖 320/360/390/768/1440 列表、详情与设置、长标题、焦点回到触发按钮、弹窗 Escape、720×450 等效放大。
- 新增本地 GitHub 替身（`local-github-stub.mjs`）与正式 A1c 启用态/三域联合浏览器配置：`playwright.combined.config.ts`、`tests/e2e/a1c-agenda.spec.ts`、`tests/e2e/three-domain.spec.ts`、`tests/support/combined-core-host.py`。

## 4. 全量验证分母

| 检查 | 命令 | 实测 |
|---|---|---|
| Core 全量 | `(cd personal-core && python3 -B -m unittest discover -s tests -p 'test*.py')` | **265/265 OK**（另 `-W error::ResourceWarning` 同通过） |
| Hermes 全量 | `python3 -B -m unittest discover -s ops/hermes` | **20/20 OK** |
| Web 全量（含回环） | `B2_LOOPBACK=1 npm test` | **351 pass / 0 fail / 0 skipped** |
| typecheck / lint / build | `npm run typecheck` / `npm run lint` / `npm run build` | 通过；lint 0 error 0 warning |
| 恢复演练 | `npm run test:recovery` | `passed (tasks=2, notes=1, media=1, files=4)` |
| A1a/A1b/移动端/探索关闭 | `npx playwright test -c playwright.local.config.ts` | **46 passed** |
| B1c 岗位单开 D01–D10 | `npx playwright test -c playwright.discover.local.config.ts` | **10 passed** |
| 科研 enabled | `RESEARCH_E2E_MODE=enabled npx playwright test -c playwright.research.config.ts` | **13 passed / 2 skipped**（禁用专属用例） |
| 科研 readonly | `RESEARCH_E2E_MODE=readonly ...` | **3 passed / 12 skipped** |
| 科研 disabled | `RESEARCH_E2E_MODE=disabled ...` | **2 passed / 13 skipped** |
| 三域联合启用（固定日程+岗位+科研） | `npx playwright test -c playwright.combined.config.ts` | **5 passed**（A1c 3 项 + 三域 2 项） |
| 差异检查 | `git diff --check` | 无输出 |

全部浏览器与 Core 检查仅使用临时 v5、本机 WSGI、合成账户/日记与无头 Chromium；外部仓库访问均为本机替身，未请求真实 GitHub。

## 5. 截图

- `docs/plan/inspirations-farm-v2/screenshots/b2-round4/` 共 32 张：列表 5 宽明暗 10、详情 5 宽明暗 10、设置 5 宽明暗 10、长标题 1、等效放大 1；明暗均由真实外观入口切换后截图；均为无横向溢出检查通过后保存。

## 6. 未运行项与剩余风险

- 未运行：真实设备（鸿蒙/真机）、真实中文输入法、读屏、真实浏览器 200% 缩放（仅 720×450 等效视口）、外部授权的 S0–S4 集成、真实科研来源/模型/飞书/Obsidian/生产服务器/部署；未进入 36 或 C1–C3。
- 按原就不自动重试的约束，待确认的写操作仍需用户显式核对或按原编号重放。
- 草稿仅在当前标签页会话内存中保留，刷新/关闭后丢失（不写浏览器持久存储）。
- A1c/三域联合测试使用本地合成替身 host 与本地 GitHub 替身，不替代真实来源、真实部署或真机验收。
- 回退：关闭 `FARM_SCHEDULE_ENABLED`/`FARM_EXTRAS_ENABLED`/`FARM_RESEARCH_ENABLED`/`FARM_FEED_ENABLED` 即可停用对应功能，无需降级 v5；回退点为 `main@45c41dc`。
