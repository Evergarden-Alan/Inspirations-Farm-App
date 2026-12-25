# 2026-12-25｜B1c 启用态、回环与 D01–D10 验收补强记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-25；B1c 启用态与 E 欠账（D01–D10 可运行自动化、隔离 Core↔Web 真实回环、A1c/B1b/B1c 联合回归与恢复）；基线 `d8af9e6`（B1c R0–R3/W0–W3 已实现，E 部分通过）。承接 [B1c 验证记录](2026-12-25-b1c-verification.md)，未修改 `personal-core/feed/ledger.py`、`tests/test_ledger.py`、Hermes、真实数据或生产配置。
- 环境：Linux；Python `3.14.10`；SQLite `3.55.0`；Node `v26.15.1`；Next.js `16.5.0`；Chromium 159.0.8154.6（Playwright 1.65.2，headless）；E2E 使用隔离测试仓库 `inspirations-farm-test-vault`、模板 Upstash（3104）、GitHub 录制代理（3105）、独立临时目录 Personal Core 回环宿主（3110）与生产构建 Web（3103，`FARM_FEED_ENABLED=1`、`FARM_FEED_WRITE_ENABLED=1`）；未访问真实 vault、生产服务器、真实 Hermes 台账、飞书或模型。

## 本轮实现

### Core 修复与验收测试
- `feed/reader.py`：详情返回真实 `previousDeadlineRaw`（来自上一修订载荷）；非法游标统一映射 `INVALID_INPUT`；`unknownCity=0` 不再与 `city` 互斥（仅 `unknownCity=1` 与 city 冲突）。
- `service/feed_app.py`：`/state` 仅接受 `save/read/intent`，`position` 仍只走 `/positions`；详情空白 `snapshot` 拒绝；非法 `/operations/{id}` 返回 400 而非崩溃；游标失效映射 400/409。
- `tests/test_feed_acceptance.py`、`tests/feed_acceptance_helpers.py`：D02 报告变体（同日重复、缺报、过期报告、失败、飞书失败、修订与旧城市不泄漏）、D03 全量筛选/分页/关键字命中非首页/旧游标 409/非法组合、D04 并发同基线仅一次提交与阅读/收藏独立、D05 职位 UUID/重名/上限 12/申请引用阻断、D06 服务错误与回执查询、D08 v3→v4 升级后新命令 + 备份恢复 + 三类回执重放 + 只读核对、D09 简报优先级/跨日计数、D10 四态意图隔离/清空/重采保持/不触发外部动作、5000 条公告三快照容量与 128 KiB 响应上限。

### Web 交互与请求边界
- `lib/feed-client.ts`：请求与正文共享总预算（读取 1500 ms、写入 3000 ms），上游忽略 abort 也停止等待；稳定错误码（`ITEM_NOT_FOUND`、`SNAPSHOT_CHANGED`、`INVALID_INPUT`、`FEED_UNAVAILABLE`）；POST 回执校验后才算成功。
- `lib/feed-handler.ts`：详情只允许 `snapshot` 参数并校验 64 位十六进制；写请求原始字节透传；字段白名单、操作 ID 与修订校验；回执必须匹配操作 ID、目标公告与职位 ID 形态。
- `features/discover/use-feed.ts`：抽取 `buildPageUrl/applyQueryPatch/queryKey`；`not_now` 在简报视图切换至全部；`409 SNAPSHOT_CHANGED` 重载；追加分页去重；详情 409 回退无快照重读；`feed-intents.ts` 同步 `reserve`、`pending` 保锁、拒绝才释放。
- `feed-pending-provider.tsx`、`feed-pending-notice.tsx`：工作区级未决登记，离开探索后在 Shell 显示核对入口，只 GET 原操作 ID，不重发、不锁日记/捕获/只读浏览。
- 弹层：`filter-dialog.tsx`、`position-dialog.tsx`、`preview-dialog.tsx` 复用 `modal-focus.ts`（Portal、背景 inert、Tab 循环、Esc、互斥）；位置对话框重开保留输入并展示重复/上限错误；复制失败保留只读文本并提示手动全选。
- `discover-view.tsx`：视图分组带 `role=group`；桌面默认首条只在首次进入自动选择，筛选不再自动跳回首条；取消收藏导致末项移出当前列表时清理详情并说明原因；列表显示阅读状态；已确认职位数与详情一致；只读模式不显示写按钮。
- 测试：`tests/feed-client.test.mjs`（5）、`tests/feed-intents.test.mjs`（4）、`tests/feed-loopback.test.mjs`（3，真实 WSGI + Web handler 列表/详情同快照、读令牌不可写、回执重放/未知/冲突、超大/慢/非法 UTF-8/重定向/上游 401、环境配置门槛）。

### 启用态浏览器验收
- `playwright.discover.config.ts` + `tests/support/discover-core-host.py`：隔离 Core 宿主仅接受 `FARM_FEED_READ_TOKEN`/`FARM_FEED_WRITE_TOKEN`，提供仅测试用 `/__test/*` 场景控制；数据为合成，临时目录释放。
- `tests/e2e/discover-enabled.spec.ts`（10 项）：D01 启用导航四入口且今日/其它页零 feed 请求；D09 简报四组计数、最高优先级去重、组切换/取消、全部 25 条分页；D02 部分覆盖/飞书失败/采集失败/旧报告；D03 连续筛选延迟/取消保留/空结果/缺失深链不顶替；D04 收藏与阅读独立、跨标签旧版本冲突需重确认、取消末项收藏移出并说明；D05 两职位不同 ID、重名拒绝、预览只读/复制/复制失败/已关联阻断/异常外链不可预览；D06 丢响应待核对跨路由、核对原 ID 不重发、服务中断保留内存只读不登出、写关闭不登出、既有工作台可用；D07 320/390/1024 布局、无横向溢出、触控目标 ≥44、弹层焦点与 Esc、暗色/浅色保持详情、桌面 53/47 两栏且不自动标已读、返回保留筛选；D10 意图五态与清空、暂不考虑移出简报后经筛选找回、重采后状态保持、无 Git/日程写请求；D08 经 Web 路由验证收藏、同操作 ID 幂等重放与未知回执 404。

## 命令与结果

| 检查 | 命令 | 实际 | 结果 |
|---|---|---|---|
| Core 全量 | `(cd personal-core && python3 -B -m unittest discover -s tests -v)` | 97/97 OK（含新增验收 11 项、B1a 4/4） | passed |
| Hermes | `python3 -B -m unittest discover -s ops/hermes -v` | 20/20 OK | passed |
| Web 单测 | `npm --prefix inspirations-farm-app test` | 302/302 pass（新增 client/intents/loopback 12 项） | passed |
| TypeScript | `npm --prefix inspirations-farm-app run typecheck` | 退出 0 | passed |
| ESLint | `npm --prefix inspirations-farm-app run lint` | 0 errors（1 既有 warning `schedule-routes.test.mjs`） | passed |
| 生产构建 | `npm --prefix inspirations-farm-app run build` | 成功，含 `/discover`、`/api/feed/*` 路由 | passed |
| 恢复演练 | `npm --prefix inspirations-farm-app run test:recovery` | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| 既有 E2E 回归 | Playwright `a1-mobile-fixes + a1a-today + a1b-capture + discover` | 46 passed（A1a/A1b/M01–M04/U1/D01 关闭态） | passed |
| 启用态 E2E | Playwright `-c playwright.discover.config.ts tests/e2e/discover-enabled.spec.ts` | 10 passed（D01–D10 覆盖） | passed |

## 未运行项与遗留问题

- **真实设备与输入法**：未在华为鸿蒙真机、软键盘/IME 组合输入、200% 浏览器放大、系统读屏上执行；已测 320/390/1024 视口、Tab/Esc、明暗主题与模态焦点。记 `not-run`。
- **像素级原型对照**：未逐屏对比 `b1c-discover.html` 截图；沿用 D 现有组件与变量。记 `not-run`。
- **生产与真实数据**：未连接真实服务器、Hermes 台账、飞书、真实来源、模型或生产部署；E2E 仅隔离测试仓库与合成数据。
- **D08 浏览器侧**：浏览器自动化覆盖 Web 路由回执重放/幂等/未知回执与启用态写入；完整 v3→v4 升级、备份、恢复、旧回执重放与只读核对由 Core `test_feed_acceptance` 合成端到端覆盖（`upgrade_feed_commands` → `backup/restore` → 重放），未通过浏览器触发升级。
- **未授权工作包**：未进入 B2、C 系列、真实来源适配或生产配置。

## 回退与恢复

- 关闭 `FARM_FEED_ENABLED` 即还原三入口与零 feed 请求；仅关闭 `FARM_FEED_WRITE_ENABLED` 保留只读与核对；不删除 v4 表或回执。
- 测试宿主与临时目录只存在于 `/tmp`，退出即删除；未改写历史证据、生产配置或私人数据。
