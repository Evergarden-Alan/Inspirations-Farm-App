# 2026-12-25｜B1c 探索与科研机会验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-25；B1c（R0–R3、W0–W3、E 隔离验证）；基线 `165fccb`；本地提交 `8089569`（规划文档/原型）、`83c536e`（Core feed/v4）、`ef19e2c`（Web discover）、`9ed7ab9`（D01 E2E）。未修改 `personal-core/feed/ledger.py`、`tests/test_ledger.py`、Hermes、真实数据或生产配置。
- 环境：Linux；Python `3.14.10`；SQLite `3.55.0`；Node `v26.15.1`；Next.js `16.5.0`；仅临时私有目录、合成数据与回环隔离；`FARM_FEED_ENABLED`/`FARM_FEED_WRITE_ENABLED` 默认关闭。

## 阶段结果

| 阶段 | 结果 | 证据 |
|---|---|---|
| R0 预检 | passed | 基线 Core 69/69、Web 284/284；SQLite 3.55 支持窗口函数；确认 v3 DDL 与 `VERSION=3` |
| R1 读投影/分页 | passed | `test_feed_paging.py` 2/2（截止日历、游标/快照校验）；`test_feed_reader.py` 3/3（空库不补数据、报告/失败批次、今日提及与修订、过滤与视图约束、读取前后 inventory 不变） |
| R2 只读垂直接入 | passed | `test_feed_service.py` 2/2（401/403/400/404/200、scope 分离、回执查询、写入 403）；Web `feed-routes.test.mjs` 2/2（guard 先于上游、关闭/未配置、查询枚举/limit 校验、detail/receipt、写法开关与 400/413/503） |
| R3 简报/页面/导航 | 部分 passed | `discover-model.test.mjs` 3/3（明确零与失败/部分/旧报告区分、链接安全、预览无状态）；`workspace-navigation.test.mjs` 3/3（关闭还原三入口、开启四入口、图标）；`discover-view` 默认简报、五内部视图、四分组、筛选、详情、只读/写入分层；`discover.spec.ts` D01 关闭开关仅三入口、零 feed 请求通过 |
| W0 存储门槛 | passed | `test_store.py` 7/7（同结构不同内容 `_check` 不同、同名错误索引/弱约束表拒绝、v3 备份内容比较）；`_check` v2+ 使用 inventory；`verify_version` 用内存参照库对比表/索引 SQL |
| W1 候选 v3→v4 | passed | `feed_v4.py` V4 DDL；`SCHEMAS[4]`、`VERSION=4`；`test_feed_upgrade.py` 1/1（v3 源字节不变、旧表内容一致、重复/缺失源拒绝）；`test_job_upgrade.py` 1/1、`test_schedule_migration.py` 5/5、`test_store.py` 7/7 兼容 |
| W2 状态/职位/回执/API | passed | `test_discover.py` 7/7（职位 UUID/重复拒绝/上限、回执先于版本、冲突、重复重放、intent 不触发动作、简报优先级、失败回滚、严格校验）；`test_feed_service.py` 写与回执 |
| W3 交互/预览 | 部分 passed | `model.ts` 纯函数与 `previewNote`；`discover-view` 意图单选只发 `/state` intent、不串联其他动作；职位确认不可删除、预览只读/主动复制、已关联阻止；`useFeed`/`useFeedDetail` 取消旧请求、快照校验、409 重载、跨页 pending 核对结构已实现；未进行完整 D02–D10 自动化与真实浏览器流程 |
| E 隔离验收 | 部分 passed | D01 关闭开关通过；A1a/A1b/M01–M04/U1 回归 45 项 + D01 = 46 passed；D02–D10 逐项尚未全部自动化；未访问真实源、模型、飞书、Hermes 或 vault |

## 全量命令与结果

| 检查 | 命令 | 实际 | 结果 |
|---|---|---|---|
| Core 全量 | `(cd personal-core && python3 -B -m unittest discover -s tests -v)` | 86/86 OK（含 B1a 4/4） | passed |
| Hermes | `python3 -B -m unittest discover -s ops/hermes -v` | 20/20 OK | passed |
| Web 单测 | `npm test` | 290/290 pass | passed |
| TypeScript | `npm run typecheck` | 退出 0 | passed |
| ESLint | `npm run lint` | 0 errors（1 existing warning schedule-routes.test.mjs） | passed |
| 生产构建 | `npm run build` | 成功，含 `/discover` 与 `/api/feed/*` 动态路由 | passed |
| 恢复演练 | `npm run test:recovery` | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| 隔离 E2E | `npx playwright test tests/e2e/a1-mobile-fixes.spec.ts tests/e2e/a1a-today.spec.ts tests/e2e/a1b-capture.spec.ts tests/e2e/discover.spec.ts` | 46 passed | passed |
| 差异检查 | `git diff --check`；`git status -sb -uall` | 无空白错误；工作区干净 | passed |

## 未运行项与遗留问题

- **D02–D10 完整自动化未运行**：当前只有 D01 与纯模型/服务层测试；多批次报告显示、跨北京时间午夜、筛选第二页/旧 cursor 409、双标签同条冲突、丢回执后跨页核对、职位已关联阻断、复制失败保留文本、跨主题/320/390/200%/IME/键盘真实浏览器、v3→v4 全链恢复与重放端到端、意图四态与重采隔离尚未形成完整 Playwright 用例；上述只能记 `not-run`，不能宣称 E 全通过。
- **R3/W3 只读与写入双模式**：`FARM_FEED_ENABLED` 另行配置读令牌；原型视觉未逐像素移植，沿用 D 现有组件与变量，未做 25 原型的独立截图回归。
- **个人意图与回执**：Core/Web 契约与事务层已通过合成测试；尚未与真实 isolated Core 回环联调 `make_feed_app` 的 Web handler（R2 仅桩测试，`service/feed_app.py` 的 `make_feed_app` 未新增独立 loopback 测试）。
- **B1c 之后**：未进入 B2、C 系列、真实来源适配、飞书、模型或生产部署；等待 Core-0a/0b、A1c、B1b、B1c 里程碑联合独立复核。

## 回退与恢复

- 关闭 `FARM_FEED_ENABLED` 即恢复原三入口与零 feed 请求；关闭写开关保留只读与核对；不删除 v4 表或回执。`upgrade_feed_commands` 源 v3 备份和目标均不改源文件，失败不发布新库。
- B1a/Hermes/真实 vault/Git 历史未改。
