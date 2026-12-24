# 2026-12-24｜Phase 4（S4 规模、文档、恢复与最终验收）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-24；S4（Tasks 1–4 + 独立审查修复）；V08、V17；分支 `fix/security-data-s4`，执行起点 `93cf26a`，功能代码至 `dfadf63`，Task 4 记录证据后完成审查修复并复验。
- 环境、样例版本、设备与浏览器：Linux；Node `v26.15.1`；npm `12.2.3`；Next.js `16.5.0`；Chromium `159.0.8154.6`；E2E 生产构建 `next build && next start`；隔离测试 vault `inspirations-farm-test-vault`；mock Upstash `3101`；GitHub 录制代理 `3102`；合成恢复演练在系统临时目录；无真实 vault 读写。
- 实际命令或手动步骤、预期、实际、passed / failed / not-run：

| 检查 | 命令/动作 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| 单元与契约测试 | `npm --prefix inspirations-farm-app test` | 全部通过 | 214 tests，214 pass / 0 fail | passed |
| TypeScript | `npm --prefix inspirations-farm-app run typecheck` | 退出 0 | 退出 0 | passed |
| ESLint | `npm --prefix inspirations-farm-app run lint` | 退出 0 | 退出 0 | passed |
| 生产构建 | `npm --prefix inspirations-farm-app run build` | 成功 | 成功 | passed |
| 隔离恢复演练 | `npm --prefix inspirations-farm-app run test:recovery` | 合成 vault 可恢复且不含边界外秘密 | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| Hermes rollover 测试 | `python3 -B -m unittest discover -s ops/hermes -v` | 全部通过 | 19/19 OK | passed |
| 隔离 GraphQL 冒烟 | `npm --prefix inspirations-farm-app run test:github` | 提交回读成功 | commit `736712021a4cf70b4e4f88197fa26066834bf729` | passed |
| 隔离 operations 集成 | `npm --prefix inspirations-farm-app run test:operations` | 提交/多文件/冲突成功 | commit `3c76f6f9f2687de836e171872c201efcca6d4e23`；多文件 `7ca1fc00689af47b6c095d195cf6c6eb607c0b70`；`conflictMapped: true` | passed |
| 隔离任务操作集成 | `npm --prefix inspirations-farm-app run test:task-operations` | addTask/subtask/setTaskDone/duplicate 成功 | parent `c9d67d49-df99-4510-83f2-4d7ee7513291`；child `2c86495a-0392-4583-82d1-5f8884a18b2f`；duplicate `da19ee84a2864c8377764184fe302dba0b3a5366`；final `9d9fc464e6c5e653adebb620a6acb21ec8acd14d` | passed |
| 生产模式 E2E | `npm --prefix inspirations-farm-app run test:e2e` | 全部通过 | 10 passed | passed |

## V08 读取规模、错误隔离与文档

| 验收点 | 证据 | 结果 |
|---|---|---|
| 首页不扫描全灵感库 | `read-only-pages.test.mjs` 验证 `/` loader 仅 `getTodos`、无 `getInspirations`；`dashboard-loader.ts` 不加载灵感列表 | passed |
| 并发有界、单文件超时/错误隔离 | `read-scaling.test.mjs` 验证并发上限（默认 8/测试 3）与顺序、单文件超时 `Read timed out`、失败 `Load failed:*` 不拖垮整页；`withTimeout` abort 并等待底层请求结束后释放槽位 | passed |
| 安全 GET 有限重试、写不重试、日志无正文 | `github-read-retry.test.mjs` 验证 GET 503 重试、404 不重试、POST 不重试、超时最多 3 次尝试；sentinel 响应正文不出现在日志 | passed |
| 读取指标只含计数/耗时/错误类别 | `read-scaling.test.mjs` 验证摘要不含私有内容；`read-metrics.ts` 日志字段白名单 | passed |
| 文档/环境/CI 与真实路由一致 | `docs-contract.test.mjs`；README/中文 README/应用 README/CLAUDE/.env.example 更新；`.github/workflows/ci.yml` 运行 app 质量门与 Python unittest，无秘密/无部署 | passed |

## V17 恢复与降级

| 验收点 | 证据 | 结果 |
|---|---|---|
| 隔离恢复笔记、任务 ID、媒体引用与灵感内容 | `scripts/recovery-drill.mjs` 在临时目录构造合成 vault，只复制允许目录并调用真实解析函数；输出 `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)`；边界外 secret 未被复制/输出 | passed |
| 恢复/回退步骤、用户状态/授权边界与降级矩阵 | `docs/plan/inspirations-farm-v2/recovery.md`；`recovery-contract.test.mjs` 检查模型/供应商/后台/网络/桌面关机/pending/Hermes/Git 历史/草稿/授权覆盖 | passed |
| 基线无内置 scheduler/cron 或模型 SDK；Hermes provider failure fail-closed | `recovery-contract.test.mjs`（无 `/cron/` 路由、无 `vercel.json`、无模型/Sentry SDK）；`ops/hermes/test_rollover.py` provider failure 用例 | passed |
| 真实云端/设备/供应商场景 | 真实 Vercel/WAF/Upstash/生产 Node、真实 Hermes 07:30 生产运行、真机/受信离线 V12、云端灾难恢复、真实模型预算/供应商故障 | not-run |

## 偏差与说明

- Task 1 审查/构建发现 `read-metrics.ts` 使用 `node:async_hooks`；客户端 `DailyDashboard` 改为直接从 `markdown-utils` 导入解析函数，避免 Turbopack 将服务器外部模块打入客户端 chunk。
- 读取重试只覆盖 GET/HEAD（408/429/5xx/网络或超时），POST 即使 503 也只尝试一次；错误响应正文从不打印。
- 文档明确 Sentry 仍是 console-only 占位、外部 Hermes 是独立作者且本仓库不部署生产任务；CI 不运行需要测试仓库 secret 的集成/E2E，相关证据来自本地隔离测试仓库运行。
- 保留用户未跟踪的 `09-vault-layout.md`、`10-vault-audit.md` 未覆盖。
- 独立审查修复（7 项 Important，均 RED→GREEN）：灵感加载失败显示 `parseError` 提示并禁用操作；`REPO_BRANCH` 一致用于 REST 读取与 GraphQL 写入；非协作 loader 超时不再阻塞、真实超时/abort 与默认并发 8 有测试；外部取消不重试、body 读取超时可有限重试、解析错误不重试；非 2xx 响应 body 取消；恢复演练仅复制精确路径并加入 vault 内 forbidden 目录；CI 最小权限与 action SHA 固定。Minor 两项延后（读取指标错误重复计数、恢复演练额外字段断言）。

## 未运行项与剩余风险

- 真实 Vercel 部署、WAF/Upstash 生产配置、生产 Node 版本复核。
- 真实外部 Hermes 07:30 生产运行与 Debian 脚本更新（仓库源码加固未部署，需另行授权）。
- 真实多浏览器标签、真机、受信离线 V12、云端灾难恢复、真实模型预算/供应商故障。
- 生产发布需单独批准；本 Phase 4 证据不构成真实数据试用或上线授权。

## 回退与恢复证据

- 停止新写入与外部自动化；保留 `pending_verification` 与回执。
- 通过新恢复提交恢复 `Journal/Inspirations/Assets/Templates`，不改写 Git 历史或任务 ID；媒体哈希与解析结果由 `test:recovery` 复核。
- 不恢复旧 Contents 写路径、旧私人缓存；浏览器本地草稿/专注与环境授权配置单独处理；恢复后重验 S0–S3 与 V17。

## 下一步

- 整分支独立代码审查；用户决定是否本地合并/推送；真实部署或隔离真实试用需另行明确授权。
