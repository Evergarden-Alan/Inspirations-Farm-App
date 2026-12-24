# F1–F3 独立复核｜2026-12-24

复核对象 `main@0c75f90`（工作区开始时干净，本地 `origin/main` 为 `bff18eb`，领先 19 个提交，未刷新远端）。对照 [前次 R1–R7](2026-12-24-independent-review.md)、[F1 记录](2026-12-24-f1-verification.md)、[F2/F3 记录](2026-12-24-f2-f3-verification.md)。**建议：允许进入 A1a 计划评审，A1b 必须先修复两项已复现的记录边界；不放行生产。**

## 复核证据

以 `git archive HEAD` 解出的干净副本测试，只复用本机已安装 `node_modules`。Linux，Node 26.15.1、npm 12.2.3、Python 3.14.10。未复制工作区环境文件，不接真实服务。浏览器运行干净副本的生产构建，模拟 GitHub 和限流服务均仅回环访问；正常登录，合成日记、浏览器时钟与模拟回执，关闭 Service Worker 以隔离在线问题。以下是本轮独立运行结果，不替代生产或外部集成。

| 项目 | 结果 |
|---|---|
| 应用目录 `npm test`、`npm run typecheck`、`npm run lint`、`npm run build` | 232/232；其余退出 0 |
| `npm run test:recovery` | passed：2 tasks / 1 note / 1 media / 4 files |
| `python3 -B -m unittest discover -s ops/hermes`；进入 `personal-core` 后 `python3 -B -m unittest discover -s tests` | 20/20、4/4；不代表服务器脚本同步或 B1b 已开始 |
| Chromium 159.0.8154.6，390×844，D=2026-12-24 | 下列 R1、专注、R3 和 N1/N2 均实际操作。只验证浏览器请求和模拟数据，未向真实仓库写入 |
| 隔离远端 35 项 E2E、真实 GitHub 集成、真机、多标签、线上服务 | 本次未重跑。35 项通过是执行者原记录，不是本次独立复验。未删除合成文件、未更改 ref，不因数据累积降低断言要求 |

### 已确认修复的路径

- **F1 / R1**：冻结到次日 03:59:35，原日输入草稿，推进 40 秒后手动切换。成功只见 D+1、输入框为空；让 D+1 单独返回 503，原日任务与可写输入均不出现，点「返回 D」重新读到原日草稿。两条路径均无业务 POST。
- **旧日计时遗留项**：先加载 D，再注入属于本标签的合成暂停会话（已计 20 秒），切至 D+1。实际点击「继续原日期计时」打开原会话；暂停状态下另点「继续」，推进 2.5 秒再点「结束专注并保存」。只发一次 `saveFocusSession`，`targetDate=D`、会话 ID 不变、追加 22 秒，模拟成功后计时存储已清除。原验证遗漏的交互本次已补测，但尚未成为仓库常驻 E2E；建议纳入 A1a 回归。
- **F2 / R2**：在含跨笔记块引用及自身块 ID 的合成日记上，直接执行生产 `OPERATION_DEFINITIONS` 的计划函数。推入生成非空 ID 且与回读任务一致；重复推入报 `DUPLICATE_IDEA`；勾选后同一计划含日记与关联灵感两份变更。此证据不是线上提交或浏览器端到端验证。
- **F3 / R3 原场景**：同页 `addNote` 返回 409 + `pending_verification` 后，输入锁定，第二次回车仍只有一次 POST。不能把这一结果外推为所有路由共享同一注册表。

## 必须先修再扩展的两处边界

### N1（高）同一浏览器文档内切换路由可丢失待核对操作

**证据**：在 `/jottings` 输入一条合成杂记，返回上述 409。通过移动端链接「今日 → 杂记」返回，`window` 上的测试标记仍在，证实不是刷新、关闭标签或重开。核对提示从 1 变 0，原文恢复，输入可用；再次回车累计 **2 个 POST / 2 个不同 operationId**。这证明客户端可重复发起，不证明远端实际重复落笔。

**定位**：`src/lib/use-pending-operations.ts` 在每个调用组件内用 `useState` 建立注册表；`src/features/jottings/jottings-card.tsx` 页面卸载后丢失它，`src/lib/date-drafts.ts` 的原有草稿却能恢复。共享的是类和 hook 的实现，不是实例。F3 的“页面重开不承诺”不能覆盖这次同文档路由切换。灵感页、日程入口也需单独验证，不把未测推断当复现。

**出口**：见 [18 B0](18-a1b-capture-plan.md)。原 ID 和锁在同一工作区内持续存在，核对只读原操作。新旧日期、不同目标互不误锁。不能通过清除原草稿或把 pending/正文塞进新 localStorage 键来规避。

### N2（高）杂记重新读取日记失败仍发送无版本写请求

**证据**：保持初始服务端读取成功，仅让浏览器端 `/api/daily?date=D` 返回 503 与 `{ok:false}`。输入合成文字再按回车，捕获到 **1 个 `addNote` POST，`baseRevision: null`**。模拟拦截未真正写入。服务端对已存在文件能拒绝缺版本请求，但若文件不存在，允许无版本创建；读取失败并不是经确认的不存在。

**定位**：`src/features/jottings/jottings-card.tsx` 的 `fetchNotes` 错误分支只返回 false，`dailySha` 起始为 null；`submittingDisabled` 和 `handleAddNote` 没有以可靠的日期快照作为写入前提。F3 已修复的 `pushIdeaToDaily` 预读失败不是这个入口。

**出口**：见 [18 B1](18-a1b-capture-plan.md)。区分 loading/error/missing/ready，明确缺失才允许无版本 `addNote`。在预读或压缩前失败不得制造待核对记录。覆盖杂记、附图与未来全局入口，不能只禁用按钮不保护快捷键。

## 后续边界

- R4 仍在：`daily-dashboard.tsx` 中计数和任务树用 `readySnapshot.tasks` 全数组，`handleToggle(index)` 直接取原数组；在合成多段日记里首个日程任务不是下标 0。[17 A1a](17-a1a-today-plan.md) 必须从读写同边界开始。提取 §A2 的区外写入用例在临时副本运行，两个区外 `setTaskDone` 计划均没有抛出预期拒绝（2/2 红灯）；仅生成内存计划，未提交。18 §B1 纯函数草案与对应合成测试在同一临时环境 1/1 通过；不是 N1/N2 已修复。
- R5（明确日期复选框）、R6（最近 50 次提交）、R7（不响应取消的底层并发）没有在 F1–F3 一并解决，继续按 [路线图](11-product-roadmap.md) 对应阶段处理。B1a 保留，B1b 不恢复。
- 测试与实现在本地提交，独立探针运行于临时目录，没有写入常驻测试套件；正式实现须先将 N1/N2 和续计点击固化为回归。不得改写原报告、清理隔离远端或以“已批准设计”替代代码授权。
