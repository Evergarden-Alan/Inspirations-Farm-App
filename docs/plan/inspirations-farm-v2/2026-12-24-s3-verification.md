# 2026-12-24｜Phase 3（S3 任务持久身份、逻辑日与客户端状态）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-24；S3（Tasks 1–12 + Pre-flight Rollover 协调复核 + 独立审查修复）；V05–V07；分支 `fix/security-data-s3`，执行起点 `2ae9236`，功能代码至 `347799e`，Task 12 补充 E2E、测试仓库任务冒烟与证据，随后完成独立审查修复并复验。
- 环境、样例版本、设备与浏览器：Linux；Node `v26.15.1`；npm `12.2.3`；Next.js `16.5.0`；Chromium `159.0.8154.6`（Playwright chromium v1255）；E2E 生产构建 `next build && next start`；隔离测试 vault `inspirations-farm-test-vault`；mock Upstash `3101`；GitHub 录制代理 `3102`；无真实 vault 读写；未改生产 Hermes 任务。
- 实际命令或手动步骤、预期、实际、passed / failed / not-run：

| 检查 | 命令/动作 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| Rollover ID 复核 | Python unittest + preflight create/merge + 负样本 + fixture tests | 隔离脚本样本保留 ID，旧规则样本失败 | Python 19/19（新增取消否定/隐私最小化/缩进用例）；candidate create/merge 通过；hermes-create/merge exit 1；fixture 6/6；candidate 哈希一致；原部署脚本哈希 `ae03fe87…`，审查后仓库源码 `806123ff…`（未部署） | passed（生产 07:30 实际运行 not-run） |
| 单元与契约测试 | `npm --prefix inspirations-farm-app test` | 全部通过 | 194 tests，194 pass / 0 fail | passed |
| TypeScript | `npm --prefix inspirations-farm-app run typecheck` | 退出 0 | 退出 0 | passed |
| ESLint | `npm --prefix inspirations-farm-app run lint` | 退出 0 | 退出 0 | passed |
| 生产构建 | `npm --prefix inspirations-farm-app run build` | 成功 | 成功 | passed |
| 隔离 GraphQL 冒烟 | `npm --prefix inspirations-farm-app run test:github` | 提交回读成功 | `ok: true`；commit `a3a103d836af7495a95459e6a2dd82d2c435bf5d` | passed |
| 隔离 operations 集成 | `npm --prefix inspirations-farm-app run test:operations` | 提交/多文件/冲突成功 | commit `78d349cb10de6967b43bb3b111a2603471121278`；多文件 `bc48a48ff06883a4f45ebcf35a58c32a970256c8`；`conflictMapped: true` | passed |
| 隔离任务操作集成 | `npm --prefix inspirations-farm-app run test:task-operations` | addTask/subtask/setTaskDone/duplicate 成功 | parent `02f0cffe-4cca-4354-adbc-7a9d9c8a780d`；child `667c547c-2836-411c-98fa-ca2365c82f29`；duplicate `826d515ca53664a2fe3f877a9412120497599b83`；final `87b950f8a2274f89646da49ba8494f4e2cfe38f7` | passed |
| 生产模式 E2E | `npm --prefix inspirations-farm-app run test:e2e` | 全部通过 | 10 passed（auth 4、logical-day 1、operations 2、render 1、sw-cache 1、tasks 1；logical-day 含点击前写入断言，tasks 含子任务/删除/fence 断言） | passed |

## V05 逻辑日、任务身份与专注

| 验收点 | 证据 | 结果 |
|---|---|---|
| 03:59 开始、04:01 恢复仍绑定原日，点击后才切换 | `logical-day.test.mjs` 边界；`e2e/logical-day.spec.ts` 使用 Playwright 时钟推进 04:00，验证提示、旧 viewDate 保持与点击切换 | passed |
| 同名任务移动/消失不误写、重复 ID 拒绝 | `task-identity.test.mjs` 严格 locator 与重复 ID；`task-operations.test.mjs` 409 `TASK_NOT_FOUND` / `DUPLICATE_TASK_ID`；`task-operations-smoke.mjs` 真实测试仓库 | passed |
| 持久 ID 新建、legacy 编辑同 commit 补 ID、目标值完成 | `task-operations.test.mjs`、`e2e/tasks.spec.ts`（添加任务并验证 `^if-` 与 `[x]`） | passed |
| 旧专注严格迁移、跨日不清除、零秒不写、多标签显式接管 | `focus-migration.test.mjs`、`focus-tab-owner.test.mjs`、`focus-tab-contract.test.mjs`；跨日 UI 契约；真实多浏览器标签交互 not-run | passed（真实多标签 not-run） |
| 外部 rollover 样例保留 `^if-<uuid>` | `docs/plan/inspirations-farm-v2/2026-12-23-s3-rollover.md`、`tests/fixtures/rollover/*`、`ops/hermes/test_rollover.py`、`tests/rollover-fixtures.test.mjs`；实际隔离重放产物与 candidate fixtures 字节一致 | passed（生产 07:30 实际运行 not-run） |

## V06 Markdown 与日期修复

| 验收点 | 证据 | 结果 |
|---|---|---|
| 围栏代码块随任务完整删除 | `cascade.test.mjs` 使用 `fenced-task.md` 输出仅保留 sibling | passed |
| 混合 Tab/空格缩进子任务归属 | `cascade.test.mjs` 使用 `mixed-indent.md` 验证 parentId | passed |
| 删除最后 child 后祖先重算 | `cascade.test.mjs` 验证祖父变为 `[x]` | passed |
| 空白杂记与 summary 边界 | `markdown-fixes.test.mjs` 拒绝空白、summary 正文保留且新杂记在其后边界前 | passed |
| 多反引号 code span 与括号文件名 | `markdown-fixes.test.mjs` 与更新后的 `markdown-utils.test.mjs` 验证不重写 code span 且 `%28%29` 编码 | passed |
| 代码块标题排除与非法日期 | `markdown-fixes.test.mjs` 的 fenced `# fake`；`time.test.mjs` 的 `2026-02-30` 返回 epoch | passed |

## V07 客户端状态、归档与媒体

| 验收点 | 证据 | 结果 |
|---|---|---|
| 旧响应不覆盖新结果、事件带来源 ID | `request-generation.test.mjs`；`client-operations-contract.test.mjs` 检查 gate/sourceId/detail.sourceId 与无 detail-less 事件 | passed |
| 归档可恢复、永久删除二次确认且失败不消失 | `inspiration-archive-contract.test.mjs`；归档调用 `standalone setInspirationStatus completed/active`，永久删除仅在 result.ok 后移除 | passed |
| 草稿按日期/卡片隔离 | `date-drafts.test.mjs`；jottings 按日期存取草稿；inspiration `appendDrafts[item.id]` | passed |
| 图片切换不串图、WebP 实际编码 | `media-client-contract.test.mjs`；ProxiedImage 以 URL 绑定 state，WebP 校验 `blob.type` | passed |

## 偏差与说明

- Task 3 围栏删除新增原始 fence range 扫描，因为 mdast 对该缩进 fence 的 code 节点切片不能覆盖内部 0 缩进代码行。
- Task 6 使用显式确认 dialog 而非卡片内嵌套菜单，保证永久删除必须展示标题并二次确认。
- Task 8 DailyDashboard 的恢复提示状态通过 setTimeout 延迟设置，避免 React hooks 同步 effect setState 规则；Lambda 行为保持相同。
- Task 12 E2E tasks 在提交后通过有界轮询 GET `/api/daily` 读取权威内容，规避 GitHub REST 读一致延迟；这是测试稳定性处理，不改产品读缓存策略。
- Task 10 更新 S2 `client-operations-contract.test.mjs` 中原 `updateDaily` 断言为 `setTaskDone`；新的 task UI 契约测试覆盖全部任务操作。

## 未运行项与剩余风险

- not-run：外部 Hermes 生产 07:30 实际调度/推送/飞书投递；真实多浏览器标签交互；真实设备/受信离线 V12；真实 Vercel 部署/WAF/Upstash/生产 Node 复核；S4 规模/文档/CI；完整 CSP。
- 独立审查修复：Critical locator 重绑定与重要项（保留 marker、章节边界、fence 插入、viewDate/异步竞态、jottings 日期切换、provider 挂载刷新、focus owner/清空广播、持久归档列表、Hermes 取消/最小化/缩进、E2E 覆盖）均完成 RED→GREEN 复验；Minor 两项延后（candidate 夹具 EOF 空行、CaptureFab 无 sourceId 刷新事件）。
- 仓库 `ops/hermes/farm_rollover.py` 已加固但生产 Debian 已部署脚本未修改，需成功复验后另行授权部署；本次验证仍不代表生产发布批准；Phase 3 代码已完成但尚未合并 main。
- 回退：保留任务 ID、草稿、未保存专注与 pending 清单；不删除 vault 历史；不改写任务 ID；不恢复旧 Contents 写入路径。

## 证据位置

- `docs/plan/security-data-integrity-2026-12-07/04-verification.md` §17
- `docs/plan/inspirations-farm-v2/2026-12-23-s3-rollover.md`
- `inspirations-farm-app/tests/fixtures/rollover/README.md`
- 日志摘要见执行台账；未记录任何 PAT、会话或私人正文。
