# 2026-12-25｜Core-0b（K1–K4 隔离只读服务）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-25；Core-0b K1–K4；基线 `e382b30`（Core-0a）；未修改 `personal-core/feed/ledger.py`、`tests/test_ledger.py`、Hermes、前端页面组件、SW 或部署配置；新增 `personal-core/farm_core/{today,health}.py`、`personal-core/service/{__init__,today_app}.py`、`personal-core/tests/{fixtures/today/cases.json,test_today_contract,test_health,test_today_service,test_core_loopback}`、`inspirations-farm-app/src/lib/{today-contract,core-client,today-extras-handler}.ts`、`src/app/api/today/extras/route.ts`、`tests/{today-contract,core-client,today-extras-route,core-loopback}.test.mjs`。
- 环境：Linux；Python `3.14.10`；SQLite `3.55.0`；Node `v26.15.1`；Next.js `16.5.0`；仅本机回环临时端口与临时数据库/合成响应；未安装依赖、未启动产品 HTTP 服务、未访问真实 vault/生产配置。

## K1｜跨语言只读契约（passed）

- 共享样例：`personal-core/tests/fixtures/today/cases.json` 14 条，名称唯一，覆盖 point、complete-empty、partial-empty、overlap、left-edge、wrong-date、duplicate、wrong-local、invalid-clock、right-edge、end-at-left、reversed、too-many、extra-field。
- 红灯记录：Python 缺 `farm_core.today`；Web 缺 `src/lib/today-contract.ts` 导入失败。
- 实现后：Python `tests/test_today_contract.py` 3/3 OK（14 条共享 + 排序不改变原输入 + 非法形状/时间/日历）；Web `tests/today-contract.test.mjs` 15/15 pass（14 条共享 + 边界不可变）。
- 排序使用 ASCII 次序；返回新对象/新数组，不修改输入；Web 不引用 `node:crypto` 或服务端模块。

## K2｜只读就绪检查（passed）

- 红灯记录：缺 `farm_core.health`。
- 测试：`personal-core/tests/test_health.py` 3/3 OK：空目录不创建文件、初始化后只读探针成功且字节不变、损坏库 503 不修复、高版本/错误 application id 503、第二连接 `BEGIN EXCLUSIVE` 锁争用下 1 秒内返回 503，释放后恢复 200。

## K3｜回环测试宿主与无状态服务（passed）

- 红灯记录：缺 `service.today_app`。
- 实现：`service/today_app.py` 提供 `make_app(root, authorize, read_day=None)`（`/live`、`/ready`、`/v1/today/extras`，无状态、无默认生产入口、响应 `private, no-store`、超长响应降级 503）。
- 测试：`tests/test_today_service.py` 3/3 OK（未授权 401/范围不符 403/重复参数与非法日期 400/来源缺失 503 且零业务查询/认证异常 503/超长输出 503）；`tests/test_core_loopback.py` 1/1 OK（真实回环临时端口 200 与未授权 401，结束后线程退出）。
- 未批准生产宿主/端口/外部网络。

## K4｜Web 适配与联调（passed）

- 红灯记录：缺 `src/lib/core-client.ts` 导入失败。
- 实现：`core-client.ts` 单次预算 1500ms、无重试、上游忽略 abort 仍按时拒绝、读取原始流字节数上限 131072、严格 UTF-8 与 `validateToday`；`today-extras-handler.ts` 先 `guardApi` 再开关/配置/参数校验，统一错误码 `EXTRAS_DISABLED`/`EXTRAS_UNCONFIGURED`/`EXTRAS_UNAVAILABLE` 与 400 `INVALID_DATE`，所有分支 `private, no-store`；`src/app/api/today/extras/route.ts` 仅导出 GET 并注入 `guardApi`。
- 测试：`tests/core-client.test.mjs` 4/4 pass；`tests/today-extras-route.test.mjs` 5/5 pass；`tests/core-loopback.test.mjs` 1/1 pass（本机回环 Python 服务 → 同一 Web handler，含跨日区间与取消）；未登录/上游 401 均不触发登出且零 Core 调用。
- 全量 Web 质量门通过，见下表；未在首页挂载 extras，A1a 零请求断言保留。

## 全量命令与结果

| 检查 | 命令 | 实际 | 结果 |
|---|---|---|---|
| Core 全量 | `(cd personal-core && python3 -B -m unittest discover -s tests -v)` | 25/25 OK（0a 15 + K1 3 + K2 3 + K3 4） | passed |
| Hermes | `python3 -B -m unittest discover -s ops/hermes -v` | 20/20 OK | passed |
| Web 单测 | `npm test` | 281/281 pass | passed |
| TypeScript | `npm run typecheck` | 退出 0 | passed |
| ESLint | `npm run lint` | 退出 0 | passed |
| 生产构建 | `npm run build` | 成功（含 `/api/today/extras` 动态路由） | passed |
| 恢复演练 | `npm run test:recovery` | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| 差异检查 | `git diff --check`；`git status -sb -uall` | 无空白错误；仅本轮新增文件 | passed |

## 未运行项与剩余风险

- Core-0b 远程部署、真实服务身份/轮换、生产 DNS/TLS/隧道、Vercel→家庭网络、手机网络、真实规则存储、A1c/K5、真实数据接入、Hermes 调度、模型调用均 `not-run`。
- `FARM_EXTRAS_ENABLED` 默认关闭；配置缺失时返回 `EXTRAS_UNCONFIGURED`，不隐式回退到示例或回环地址。
- 未开始 Core-0b 之后的 A1c/B1b/C1；`23-b1b-data-design.md`、`24-b1b-implementation-plan.md` 及待提交规划改动未纳入本轮实现。

## 回退与恢复

- 关闭 `FARM_EXTRAS_ENABLED` 或断开适配器即可回退到 `EXTRAS_DISABLED/EXTRAS_UNCONFIGURED`，不删除数据库、日记或回执；本轮新增模块可整体移除回退到 `e382b30`，不触碰 B1a、Git 历史、Hermes 或 Obsidian。

## 下一步

- 等待 Codex 独立复核 Core-0b K1–K4；不启动生产服务、不提前进入 A1c、B1b 或部署。
