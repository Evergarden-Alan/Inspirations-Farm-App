# B2.1 第二轮工程补强验证记录（P1–P4）

> 2026-12-25，基线 `main@e4da8d4`（`personal-core` SQLite **v5**，`VERSION=5`）。本轮只修复
> [第二轮复核报告](2026-12-25-b2-round2-review.md) 中已有合同覆盖的 P1–P4；未修改、删除、跳过或削弱
> [独立复现脚本](prototypes/b2-round2-review.py) 与复核报告，未新增 v6，未修改 Web、服务、Hermes、来源、模型或真实数据。

## 1. 红绿灯与分母

### 独立复核脚本

```bash
python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-round2-review.py -v
```

- 修复前（基线 `e4da8d4`）：14 个测试方法，**1 通过 / 13 未通过**（`failures=12, errors=3`，不是 15 个根因）。
- 修复后：**14/14 通过**，`OK`。

### 正式回归测试

新增 `personal-core/tests/test_research_round2_fixes.py`（P1–P4，33 个测试方法，含子用例），先固化独立脚本情景和补充边界，再修复实现。

- 当前：`PYTHONPATH=.:tests python3 -B -m unittest discover -s tests -p 'test_research_round2_fixes.py'` → **33/33 OK**。
- 科研定向：`PYTHONPATH=.:tests python3 -B -m unittest discover -s tests -p 'test_research_*.py'` → **113/113 OK**。
- Core 全量：`python3 -B -m unittest discover -s tests -p 'test*.py'`（在 `personal-core/`）→ **210/210 OK**。
- Hermes：`python3 -B -m unittest discover -s ops/hermes`（仓库根）→ **20/20 OK**。
- 既有今日/岗位 Node↔Python 回环：`node ... --test --test-isolation=none tests/core-loopback.test.mjs tests/feed-loopback.test.mjs` → **4/4 OK**。
- `git diff --check`：无输出；工作区无未跟踪的 `__pycache__`。

## 2. P1 · 身份、版本与事务

- **迟到正式 DOI 不移动私人目标**：`repository.py` 不再调用 `_merge_works`，不删除或搬移已有 `rs_work/rs_key/rs_library/rs_read/rs_link/rs_receipt`。arXiv → Crossref 与 Crossref → arXiv 两个到达顺序均通过；已发布卡片外键完整（`PRAGMA foreign_key_check` 为空）。
- **两端已建档**：已有不同 work 时保留双方身份与键，只记录 `candidate` 关系待人工裁决；同批两对混入仍保持两条独立论文。身份冲突行隔离为 `identity_conflict`，邻项正常入库。
- **同版重采不造修订**：按 `(wid,edition)` 最近一版的有效内容 digest 比较，相同只写 `rs_seen`；A→B→A 保留三修订；v9/v10 按数值比较，不按字符串；正式版仅题录时不取代摘要级预印本。
- **撤稿不因无关批次传播**：移除每次采集的 `_reconcile_notices` 滚动改写；通知只绑定到明确目标与已核 `corrects` 证据，历史已发布卡片不变；`issue_warnings` 读取最新撤稿并标记旧卡，重复通知与已关联报道保持幂等。
- **业务 ID 统一 UUID**：新建 `wid`/`vid` 使用 `uuid4()`，不再带 `work-`/`version-` 前缀；历史测试未硬编码新前缀，未来校验未放宽。
- **内部证据与白名单**：`projection.public_fields` 仅持久化 31 的 12 个白名单字段；解析 metadata 保留在 `rs_run.report_json.internal` 供迟到关系/撤稿核对，不进入 `rs_version.payload_json`。

## 3. P2 · 批次与连续日期

- `prepare_run`：信封损坏、全坏、全部请求失败→`failed`；部分有效→`partial`；完整合法空→`ok`。保留 `issues` 位置/原因码、`truncated`、`next_hint`；单源批次拒绝混源候选（`source_mismatch`）；失败不进水位；`stale_watermark` 拒绝迟到旧窗口。
- `build_issue` 改用**当日上海自然日**的 `rs_run` 集合 + `rs_seen` 固定候选，并排除已发布 `vid`；不再把所有历史 run/work 当本期。
- 失败日（全部 run 失败）生成 `manifest.status='failed'`，`publish` 拒绝且不建期、不重发昨日；部分成功日记录来源范围并允许 `partial` 发布；成功空日发布空期（0 卡）；次日恢复只使用当日 run，不继承旧失败。
- 已覆盖同日同 iid 幂等重试/冲突、上海 23:59→00:00 边界、旧批晚到、连续三日状态与实际卡数。

## 4. P3 · 发布与读取合同

- 构建与 `publish` 复核共用 `_select` 同一套确定性选材（按当日 run、已发 `vid`、偏好、回归字段与声明规则）；锁外构建、锁内重新计算快照并要求 `manifest.snapshot` 完全一致；`publish` 严格校验有序卡片、连续 `pos`、理由、读法、guide 结构、引用与 `manifest` 的 `preview/counts/selectionDigest/runIds/sources/status/warnings`，首次与重放都比实际写入内容。
- `guide` 校验引用 `validate_blocks(origin, allowed_vids)`：`fact` 无同版定位引用直接拒绝；`origin` 白名单校验。
- 人工读法覆盖：`rs_library.mode` 接入 `choose_mode` 覆盖；仅当无覆盖时由命中关注项决定。桥接依据来自受控合成 metadata（`bridgeBasis`），缺依据不伪造桥接；`explore` 不为 direct/bridge 项补位。
- 已核 `reports` 关系把关联新闻折叠为论文卡片的 `auxiliary` 附属来源，不再作为独立研究卡片，不转移论文收藏/批注；独立新闻仍可读。
- 迟到撤稿不修改已发布 `rs_card` 快照；`issue_warnings` 返回 `withdrawn=true` 及撤稿依据。

## 5. P4 · 迁移预检

- `upgrade_copy` 在任何副作用前对 `source`、`backup_dir`、`target` 做预检：绝对规范路径、存在/父目录私有检查、两两三路径不重叠（父子/别名）、目标与备份都必须不存在；预检失败不创建备份、不删除调用者已有目录。
- 历史 `upgrade_jobs`、`upgrade_feed_commands`、`upgrade_research` 入口保留；真实 D08 链（v3→v4 恢复副本→`upgrade_research`→v5 科研写入并发布→30 表备份/恢复→重放 3 个岗位命令与 2 个日程命令→新岗位 rev 5）在 `P4MigrationTest.test_real_d08_chain` 通过。

## 6. 实际证据

### 连续四日/失败日/成功空日（隔离合成库）

| 日 | ingest 状态 | manifest.status | 卡片数 | publish 结果 |
|---|---|---|---|---|
| 2026-12-25（day0） | ok | ok | 1 | 成功，seq=1 |
| 2026-12-26（day1，失败） | failed | failed | 0 | 拒绝（`invalid_manifest`），未建新期 |
| 2026-12-27（day2，成功空） | ok | ok | 0 | 成功，seq=1（空期） |
| 2026-12-28（day3，改摘要） | ok | ok | 1 | 成功，seq=1 |

- day0 卡片 `wid` 在 day3 修订后保持不变；`vid` 改变（修订新版本）；day0 原卡快照保留。
- 迟到撤稿（crossref 通知改为 `retraction`）：`issue_warnings(iid_day0)` 返回 `withdrawn=true`，`notices` 为 `crossref:update-to:retraction`；发布后的 `rs_card` 行逐字节不变。
- 备份/恢复：含 2 张卡的 v5 库 30 表 `inventory` 在备份与恢复副本上均与源完全一致。
- D08 真实链：`test_real_d08_chain` 通过，源 v4 字节未变、原 15 表逐表一致、备份 v4 可读、目标 v5 30 表；恢复副本重放岗位/日程命令不改变冻结状态。

## 7. 旧测试契约冲突说明

1. `tests/test_research_ingest.py::test_identity_attach_and_retraction_stay_separate`：旧用法把 Crossref 候选放进 `source='arxiv'` 单批，违反 P2 单源批次合同。现拆为各自来源的独立批次，保留“预印本+正式版共享 work、通知独立、撤回不合并”的断言，并保留 `corrects`/`verified_notifications` 反向保护。
2. `tests/test_feed_upgrade.py`：旧用例创建已存在空备份目录并依赖升级入口 `rmdir()`。P4 合同要求备份目录必须不存在且预检无副作用；改为断言已存在目录被拒绝且目录保留，再使用新备份路径完成原 v3→v4 断言。
3. `tests/test_research_issue.py::test_readable_synthetic_brief`：旧断言要求 3 条新闻都成为独立新闻卡；31/33 与 P3 合同要求已核 `reports` 新闻折叠为论文附属来源。改为 2 条独立新闻卡 + 论文卡 `auxiliary` 含关联报道。
4. `test_research_round2_fixes.py` 中新增用例的红灯依据：
   - 上海晚到旧批按水位合同断言 `stale_watermark`（拒绝而非接受）；
   - “全部失败日”只有 failed run 时为 `failed`，不是 `partial`；
   - 桥接/空日等断言按当前偏好与 `mix` 配置构造（默认 mix 为 `[0,0,100]`，桥接测试显式设置 `[0,100,0]`）。

## 8. 未运行项与边界

- 未运行全量 Web、浏览器 E2E、真机、真实 Core/Web 切换或生产访问；未访问真实数据库、真实来源、模型、Hermes、飞书、Obsidian 或任何生产部署。
- 未进入 34、35、36 文档范围；未新增科研服务、路由或前端。
- 本轮不宣称完整 V14 通过；以上仅为隔离数据层与合成来源门禁证据。

## 9. 回退

- 本轮不改变 SQLite schema（仍为 `version 5`），可在不降级数据库的前提下回退本轮 Python 变更。
- 回退点为 `main@e4da8d4` / 文档提交 `56e8b43`；保留 Codex 复核报告与脚本原样。
