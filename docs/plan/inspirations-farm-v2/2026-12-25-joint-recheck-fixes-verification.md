# 第二次联合复验定向修复验证记录（W1–W4）

> 2026-12-25 · 基线 `main@b91bfc1`。按 [联合复验报告](2026-12-25-joint-recheck.md) 范围仅处理 W1–W4（N1–N4、H1–H7）。SQLite 保持 v5，未改正式 API 合同，未新增依赖，未推送远端。Codex 新复核报告与 `prototypes/joint-recheck/` 原样提交在 `662e537`，原 `joint-review/` 与三套历史脚本未改动。

## 1. 提交

- `662e537` `docs(plan): add second-round joint recheck report and probes`（原始复核资产）
- `0bc1b11` `fix(w1)` 草稿版本保护与后续编辑保护
- `02cd0a3` `fix(w2)` 首次提交与原编号重放统一处理
- `396332f` `fix(w3/w4)` 日程实际历史判定与远期容量保护

## 2. 先红后绿证据

| 探测 | 基线（`662e537`） | 修复后（`396332f`） |
|---|---|---|
| `joint-recheck/history.py` | 0/7 通过，`failures=7, errors=1`（H6 两个子断言） | **7/7 OK** |
| `joint-recheck/run.py` | N1、N2、N3 失败，N4 通过（1 passed / 3 failed） | **4/4 passed** |
| `joint-review/schedule.py` | 5/5 | **5/5** |
| `joint-review/run.py` | J 7/7 + K 3/3 | **10/10 passed** |
| `b2-round2-review.py` / `round3-entry.py` / `round4-entry.py` | 14/14、5/5、11/11 | **14/14、5/5、11/11** |

新增正式回归：
- `tests/research-drafts.test.mjs`（6 项）：远端分歧检测、清空/退回原文的后续编辑、显式选择本地与对齐 revision。
- `tests/research-pending.test.mjs`（8 项）：统一结果分类、重放刷新信息在 forget 后仍可用、拒绝仅释放对应目标。
- `tests/schedule-pending.test.mjs`（2 项）：日程重放分类与按目标释放。
- `tests/schedule-effective.test.mjs`（2 项）：默认生效日（含 04:00 前与已开始节点）与跨日运算。
- `personal-core/tests/test_schedule_history_fixes.py`（17 项）：H1–H7 对应行为、128 条合法可读、第 129 条拒绝且无修订/回执变化、远期边界、恰好开始时刻、幂等重放。

## 3. 修复要点

- **W1**：恢复跨页草稿时按 `(wid,vid,step)` 对照 `originalText` 与远端当前记录，分歧标记 stale；普通保存与保存并继续共用 `canSubmitWithoutChoice`，未选择本地前不发写请求；冲突比较绑定原 `wid/vid/step`，选择本地后对齐所见远端 revision 并用新 operationId 重试。在途保存记录提交快照，回执迟到时仅当草稿仍等于提交文本才清除；清空或改回原文作为后续编辑保留。不新增浏览器全文持久化。
- **W2**：`classifyCommandResult` 统一首次提交与原编号重放；404 查无回执仍保持待核对，不自动重放；原编号重放明确 `REVISION_CONFLICT`（或其他确定拒绝）释放锁、保留草稿、重读并展示本地/远端比较（跨路由返回同样处理），成功重放先传 refresh 信息再 forget；日程待核对通知使用同类分类并释放后刷新；保留 N4 路径。
- **W3**：Core 共享 `_judge_command`，在写事务内用服务端上海时间核对变更前/后实际生效实例：修订/停用不得触及已开始或已结束历史实例；取消/调整按当前有效覆盖时间判断，拒绝移入过去；恢复检查例外与实际节点已开始；受影响例外按前后适用性（日期区间、星期、启用、节点 ID）区分 `suspended`/`reactivated`，重新生效要求预览并 `confirmAffected`，仍适用的取消不误报。最终校验在写事务内执行，拒绝时业务表、集合 revision 与回执不变，幂等重放先查回执。Web 编辑器默认生效日取今天或已开始节点后的下一上海日历日，停用生效日可编辑，受影响例外显示状态。
- **W4**：容量校验枚举所有规则生效/结束、例外日期及相邻跨日边界，并在每个边界后检查一整个星期；合法 128 条可读，第 129 条拒绝为 `CAPACITY_EXCEEDED` 且无部分写入、无新修订，不逐日扫描多年、不放宽读取上限、不截断。

## 4. 全量验证

| 检查 | 命令 | 实测 |
|---|---|---|
| Core 含 ResourceWarning | `python3 -B -W error::ResourceWarning -m unittest discover -s tests -p 'test*.py'` | **282/282 OK** |
| Hermes | `python3 -B -m unittest discover -s ops/hermes` | **20/20 OK** |
| Web 全量含回环 | `B2_LOOPBACK=1 npm test` | **361 pass / 0 fail / 0 skipped** |
| typecheck / lint / build / recovery | `npm run typecheck`、`npm run lint`、`npm run build`、`npm run test:recovery` | 全过；lint 无警告；recovery `tasks=2, notes=1, media=1, files=4` |
| 科研 enabled | `RESEARCH_E2E_MODE=enabled npx playwright test -c playwright.research.config.ts` | **13 passed / 2 skipped** |
| 科研 readonly | `RESEARCH_E2E_MODE=readonly ...` | **3 passed / 12 skipped** |
| 科研 disabled | `RESEARCH_E2E_MODE=disabled ...` | **2 passed / 13 skipped** |
| 三域联合 | `npx playwright test -c playwright.combined.config.ts` | **5 passed** |
| A1a/A1b/移动端/探索关闭 | `npx playwright test -c playwright.local.config.ts` | **46 passed** |
| B1c D01–D10 | `npx playwright test -c playwright.discover.local.config.ts` | **10 passed** |
| 差异检查 | `git diff --check` | 无输出 |

全部使用临时 v5、本机 WSGI/合成账户与无头 Chromium；外部访问仅本机替身。`researh-visual` 用例会重写截图，运行后已恢复原提交截图避免无关视觉变更。

## 5. 未运行项与残余风险

- 未运行真实设备/IME/读屏/真实浏览器 200% 缩放、外部授权集成、真实 GitHub/Obsidian/科研来源/模型/飞书/生产部署；未进入 36 或 C 系列。
- 已知限制：草稿仅在当前标签页会话内存；待确认写操作仍需用户显式核对或按原编号重放；容量校验覆盖变更边界后一周，不再逐日扫描远期所有日期。
- 回退：关闭对应功能开关即可停用，不降级 v5；回退点为 `b91bfc1`。
