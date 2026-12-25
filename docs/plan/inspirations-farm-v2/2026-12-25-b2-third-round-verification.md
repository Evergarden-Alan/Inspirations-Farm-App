# B2 第三轮验证记录（T0 前置修补 + 34 号 B2/B3/E1–E3）

> 2026-12-25 · 基线 `main@774d1bf`（SQLite `VERSION=5`）。按
> [第三轮补充](2026-12-25-b2-round3-gate.md) 与 [34](34-b2-service-plan.md) 执行 T0 与 B2/B3/E1–E3。
> 保留两轮独立复核脚本和原始报告原样；未新增 v6、未改 Web 全局导航/页面、未连接真实 Core/来源/模型/外部服务。

## 1. 测试分母与结果

| 命令 | 结果 |
|---|---|
| `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-round3-entry.py -v` | 基线 5 个用例 **0 通过**（先固化到正式回归），修复后 **5/5 OK** |
| `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-round2-review.py -v` | **14/14 OK** |
| `test_research_round2_fixes.py`（含新增 T0Round3Test） | 41/41 OK |
| `test_research_*.py` | **151/151 OK** |
| Core 全量 `test*.py` | **248/248 OK** |
| Hermes `ops/hermes` | **20/20 OK** |
| 既有今日/岗位 Node↔Python 隔离回环 | **4/4 OK** |
| Web `npm test`（含 research-contract/routes/loopback，回环默认显式 skip 1） | **312 通过 / 0 失败 / 1 skipped（B2_LOOPBACK 未设）** |
| `B2_LOOPBACK=1 ... research-loopback.test.mjs` | **2/2 通过 / 0 跳过** |
| `npm run typecheck` | 通过 |
| `npm run lint` | 0 errors（1 条既有 `tests/schedule-routes.test.mjs` 未使用变量 warning，非本轮文件） |
| `npm run build` | 通过，含 `/api/research/*` 全部路由 |
| `npm run test:recovery` | `recovery-drill: passed` |
| `git diff --check` | 无输出 |

## 2. T0 前置修补（先红后绿）

- **T0.1 身份补键**：`research/repository.py::_resolve_identity`。已命中原 `wid` 时先核全部可信同版键，未被占用的新键绑定原 `wid`（PMID→带 DOI 同版→Crossref 只保留一个 work，DOI 键指向原 wid）；两到达顺序、重复补键、已有私人 `rs_library/rs_receipt` 保持；冲突键不残留部分键、不把普通关系提及别名化。
- **T0.2 入库最终状态**：`ingest` 在身份冲突隔离后重算最终状态：全部候选被拒绝→`failed`，有有效邻项→`partial`；两者 `watermark=NULL`，原子更新 `rs_run.status/watermark/report_json`，同 rid 重放返回一致结果；拒绝行内部证据从 `report_json.internal` 清除，不干扰通知/关系。正式测试覆盖双键跨 work 冲突（`test_t01_conflicting_key...`、`test_t02_conflict...`）。
- **T0.3 首次冻结发布**：`publish` 首次与重放均核对锁内 `_select` 重算的规范化规则导读（`matches/modeReason/blocks/origin`）与实际偏好修订，合法结构但不匹配实际选材的导读被拒且所有表不变；同 iid 合法重放保持。
- **T0.4 状态读取**：`publish_error` 只统计该上海自然日的检查状态，`lastUsable` 取 ≤当日的最近可用期；保留 `{day,status,lastUsable}` 兼容形状。覆盖失败后成功、成功空、部分、无检查、历史日不受未来期影响。

新增正式回归：`tests/test_research_round2_fixes.py::T0Round3Test`（8 个测试），先红灯（失败 8）后全绿。

## 3. 34 号实施

### B2 · 命令外壳与偏好配置
- 新增 `research/{commands,preferences}.py`、`tests/test_research_commands.py`：`parse_command` 严格白名单/UUID/枚举/bool 冒充 int/重复标签拒绝；`apply` 要求事务内，先按 `rs_receipt.operation_id` 查回执比对摘要（同摘要重放旧回执、异摘要 `operation_conflict`），再 CAS（`revision_conflict`），Core 自行计算规范化 SHA-256；覆盖 `replacePreferences/createObject/renameObject` 与注入回执写失败整体回滚。

### B3 · 双轨阅读、书签、批注、关联
- 新增 `research/reading.py`、`tests/test_research_reading.py`：`reduce_reading` 纯函数不改输入；`apply_work` 校验 vid 归属与 work kind；`setFlags/setMode` 共用 `rs_library.rev`；`checkpoint` 仅改指定阶段槽，`setStage` 不清文字；6 阶段可暂停、切轻读再回精读，文字/阶段保留；`setLightDone` 独立；`setFinished(true)` 需 `original=true` 且 `stage=6`，自报不改变材料等级；结束后拒绝编辑直至重新打开；新闻拒绝精读、题录可存本人判断；`setLink` 增删单键、缺对象 `not_found`、`rs_link` 不触发关注；跨 work vid 误传拒绝；陈旧第二标签 409、原 ID 重放、注入回执失败全回滚。

### E1 · 科研只读投影、分页、快照与回执
- 新增 `research/{reader,paging,contract}.py`、`tests/test_research_reader.py`、`tests/fixtures/research/contract.json`：`page/detail/preferences/objects/receipt` 全在 `BEGIN...ROLLBACK` 读事务内；`latest` 取最近检查日（含 failed）及来源 accepted/rejected，`lastUsable` 独立；`issue` 为首选展示期；视图 `brief/active/later/saved/linked` 与 limit 1–30；cursor 绑定内容无关快照指纹与筛选，写后/复用筛选 409 `snapshot_changed`/`invalid`；`detail` 区分当前/旧版、`card=null` 无期或撤稿/失权、`reading` 无用户态零值且不插行；撤稿旧卡 `withdrawn` 并隐藏标题/why/payload、保留个人原话；`display=false` 隐藏 payload；读取前后 30 表 `inventory(db,5)` 一致；响应不含 `metadata/internal`；共享 JSON 金标由 Python 与 TS 同测。

### E2 · Personal Core WSGI 科研路由
- 新增 `service/research_app.py`、`tests/test_research_service.py`、`tests/test_research_loopback.py`：按 31 路由，`research:read/research:write` 作用域隔离，岗位 `feed.read` 令牌 403；严格 query/路径/JSON 重复键/bool/Content-Length/超限/非 UTF-8；`POST /v1/research/commands` 在 `write(root)` 提交后才返回 200；冲突映射 409，异常 503 且无内部细节；真实 `127.0.0.1:0` HTTP 回环验证 200/400/401/403/409/413 与同 ID 重放。

### E3 · Next 代理、合同与跨语言真实回环
- 新增 `src/lib/{research-contract,research-handler,research-client}.ts`、6 个 `/api/research/*` route 文件与 `tests/{research-contract,research-routes}.test.mjs`：判别联合与运行时严格校验（无 `as` 代替），共享 `contract.json` 一次喂 Python/TS，错 vid、非法枚举、缺字段、无引用 fact 双方均拒绝；`guardApi` 前置，POST 用 `{mutation:true}`、动态路由 `await params`；`handleResearch` 仅构造固定 Core 路径；禁用/未配置/未登录/写关 0 Core 请求；`private, no-store`、禁重定向、超时与有界流读取、写不自动重试；`envResearchAdapter` 要求全部服务器配置，岗位与科研开关独立。
- 新增 `tests/research_loopback_fixture.py` 与 `tests/research-loopback.test.mjs`（仅 `B2_LOOPBACK=1` 运行，非跳过）。

## 4. 真实跨层场景证据（`B2_LOOPBACK=1` 通过）

Python 子进程隔离 v5（含 C2/D2 合成入库发布、论文 v1/v2 两个版本）→ Node 真实 adapter 与 `handleResearch` 处理器：

1. 代理读取简报（`view=brief`）得到合成论文卡与 64 位快照。
2. 读取详情，确认 v1、v2 版本并存，当前为 v2。
3. 保存 v1 第 3 阶段批注（`checkpoint`）得到回执 revision=1。
4. 切换 `light` 再恢复 `deep`，v1 的 stage=3 与第 3 槽文字保留。
5. 收藏为 true 后读取 v2：`library` 共享 `saved=true/mode=deep`，`reading` 为独立 v2 空白（stage=0、第 3 槽为空）。
6. 第二标签用旧 revision 写 `setFlags` → Web 409 `REVISION_CONFLICT`，无写入。
7. 模拟提交成功但响应丢失（真实 Core 已提交，adapter 抛错）→ Web 503。
8. 用原 operationId 查回执 → 200，revision=5；详情确认 v1 stage=5、library revision=5。
9. 关闭写入（`writeEnabled:false`）→ 新写 503 `RESEARCH_WRITE_DISABLED`，同回执仍可读且一致。
10. 停止子进程、SQLite 行数核对（5 条回执、1 条 rs_read、library rev=5）→ 备份并恢复到新目录 → 新 `127.0.0.1` 随机端口启动（端口不同）。
11. 原命令原 operationId 重放 → 回执完全一致；复核回执数、rs_read 行数、library rev 与卡片数均无重复增长。

同链路另验证：未登录/禁用/未配置/写关 0 Core 请求；上游 401/403 映射 503 而非 Web 401；超时/超限/非法 UTF-8/非法合同响应均 503；`private, no-store` 头存在。

## 5. 契约冲突说明与残余风险

- 旧正式测试未因本轮修改；T0 新测试与既有 121 项科研测试、Core 全量同时通过。
- `test_research_round2_fixes.py` 当前 41 项（此前记录写 33，为分项相加误差；本轮新增 8 项 T0）。
- 未运行项：全量 Web 浏览器 E2E、Playwright、真机、全量 Web 远端测试、真实来源/模型/Hermes/飞书/Obsidian/部署；未进入 35、36 号文档；未修改全局导航与正式页面。
- 残余风险：Web 科研客户端/处理器目前只做数据层与路由层验证，尚未接入 30/35 的正式交互界面；`latest` 的跨源同批次统计按 31 的每日检查范围实现，后续若有多 scope 需在 35 明确展示口径；`auxiliary` 仍为构建时折叠信息，未作为详情返回字段（34 未要求扩展 31 JSON）。

## 6. 实际提交（本地，未推送）

- `c730dba` `fix(b2): T0 round3 prerequisites`
- `7512aea` `feat(b2): B2 personal commands and B3 dual-track reading`
- `7b9bfab` `feat(b2): E1 read projections and E2 WSGI research app`
- `8b12b58` `feat(e3): research Next proxy, contract and client`
- `2842913` `test(e3): cross-layer research loopback scenario`
- 文档提交：`56d7b3f` `docs(plan): add B2 round3 gate and entry probes`
- 本记录：`docs/plan/inspirations-farm-v2/2026-12-25-b2-third-round-verification.md`

## 7. 回退

- 未改变 SQLite v5 schema；可回退本轮 Python/TS 变更而不降级数据库。
- 回退点 `main@774d1bf`；保留两轮 Codex 复核脚本与报告原样。
