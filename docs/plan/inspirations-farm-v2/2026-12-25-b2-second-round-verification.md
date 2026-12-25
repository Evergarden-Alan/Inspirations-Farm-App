# 2026-12-25｜B2 第二轮（H1–H3、A2/A3、C2、D2）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-25；B2 第二轮前置修补 H1–H3、数据库基础设施 A2/A3、合成入库 C2、冻结简报 D2；基线 `2a36ea4`（补充文档提交后）；代码提交 `1e653f7`（H1–H3 修补）、`a9372ec`（A2/A3）、`5efb604`（C2/D2）；本记录单独提交。未修改 Web、导航、科研 WSGI、Hermes、生产配置或真实数据。
- 环境：Linux；Python `3.14.10`；SQLite `3.55.0`；Node `v26.15.1`；仅临时私有目录、内存库、合成夹具与本机回环；无联网、模型调用、飞书、vault 或生产访问。

## 第一阶段：H1–H3 前置修补

| 项 | 结果 | 证据（先红后绿） |
|---|---|---|
| H1 身份关系/撤稿勘误/DOI/不可变 Candidate | passed | 复现：Crossref 夹具第二条 `update-to[0].type` 从 correction 改 retraction 后两次 Candidate 相等；`corrects` 已核边错误 attach 到原文 wid；DOI 接受 `10.1234/A\x00B` 且 `Ä/ä` 合并；`payload['rights']['display']` 可改。修复：`crossref.py` 保留 `metadata.notifications` 的 kind/target/basis/verified，只有 correction/retraction 进 `corrects` 且未知 type 不核验；`identity.resolve` 仅允许可信同版键或已核 `preprintOf` 共享身份，`corrects`/`candidate`/`reports` 保持新 work；新增 `reports_target`/`notification_target` 仅做展示折叠与通知目标，方向错误/通知先到/双方已有不同 wid 均覆盖；`doi_key` 拒控制字符、仅 ASCII 折叠；`types.Candidate` 递归冻结并提供 `payload_json`。`test_research_identity.py` 13 项、`test_research_sources.py` 14 项通过 |
| H2 坏行/日期/信封 | passed | 复现：Crossref `title=[42]`/`author=1`/`issued='2026'`、PubMed `title=12`/`authors=1` 整页抛 TypeError，PubMed `2026 Feb 31` 输出不存在的 `2026-02-31`；Atom/RSS `<error>` 返回 `([],[],None)`。修复：显式容器/字段类型与日历日期校验，坏行隔离保留邻项与原因码；Atom/RSS 显式错误元素返回 `bad_envelope`，保留正常空与部分坏行；PubMed `_date` 严格日期并拒绝非法日历。`test_research_sources.py` 中新增断言全部通过 |
| H3 解析→投影→选题契约 | passed | 复现：`sort_key` 对 arXiv ISO 时间/Crossref 日期 `int()` 抛错；`trusted_source='false'` 为真、缺摘要 abstract 可入选；`fact` 空白名单 refs=[] 通过；`classify` 对直接命中仍置 explore，`[0,0,100]` 可补位。修复：新增 `research/projection.py`（唯一投影、保留日期精度、元数据与持久字段分离）；`evidence.eligible` 要求严格布尔信任、显示权、abstract 必须有摘要、独立 news 可入简报、仅题录仅资料库线索；`validate_blocks` fact 必须有同版可定位引用；`classify` 仅无 direct/bridge 时 explore=true；`sort_key` 支持 ISO/日期并缺失置后。`test_research_rank.py` 12 项通过 |

## 第二阶段：A2/A3 数据库基础设施

| 项 | 结果 | 证据 |
|---|---|---|
| A2 候选 v5 15 张 rs_* 表 | passed | `farm_core/research_schema.py` 注册 V5 15 表与 RS_ORDER；`store.SCHEMAS[5]`；`apply_v5` 要求事务与 v4，逐条 execute 非 executescript，核 FK；`test_research_schema.py` 5 项覆盖 30 表、verify_version、重复键/错配 (wid,vid)/阶段 7/无声明完成/失败水位/重复 card 排名/外键/命名空间/关系约束、中途 DDL 回滚 v4 |
| A3 完整性/隔离升级/恢复 | passed | `feed_schema.inventory` 支持 2/3/4/5（v5 含 30 表，仅 v5 追加 rs_*）；`snapshot._check` 按版本直接 `inventory(db,version)`，`backup/restore` 默认参数绑定运行版本；`migrations.upgrade_research` 复用 `upgrade_copy(old=4,new=5)`；`store.VERSION=5` 且新库 `initialize` 走 apply_v4→apply_v5。`test_research_upgrade.py` 4 项：非空 v4 → 备份/目标、v4 原表不变、rs 表全空、注入异常不发布、目标/坏源拒绝、v5 含科研内容/阅读批注/回执/outbox 的备份恢复逐表一致、等长改字 inventory 与 `_check` 均报差异、恢复后日程/岗位读写与回执重放 |
| 历史保护 | passed | D08 改为显式 `version=4` 的备份/恢复与 `historical_scope`，三库（升级写入 v4/备份/恢复）逐表计数与内容比较，恢复后按原输入重放 save/position/intent 并核对 positionId/回执无新增，再验证 schedule 回执重放；`test_store` 当前库 `_check(db, VERSION)`、`test_feed_upgrade` 显式 `connect(v4,version=4)`；Core 全量 174 项通过；Hermes 20/20；Node↔Python `core-loopback`+`feed-loopback` 4/4 通过 |

## 第三阶段：C2/D2 入库与简报

| 项 | 结果 | 证据 |
|---|---|---|
| C2 合成批次与幂等入库 | passed | `research/batch.py`：跨页重复去重、同版内容冲突隔离、部分失败/截断不推水位、全失败 failed、正常空 ok、摘要不含重试时间；`research/repository.py`：同 rid 同摘要重放、异摘要 `run_conflict`、按源/scope 水位拒绝迟到更早窗口、身份 resolve（预印本/正式版同 work、撤稿/更正另 work）、verified 通知关系与撤稿状态、A→B→A 保留历史、迟到旧版本仅追加历史、同内容新 run 只增观察、跨 run 预印本/正式版按 DOI 合并、事务回滚与私人表不变。`test_research_ingest.py` 13 项 |
| D2 无模型冻结简报 | passed | `research/issue.py`：`build_issue` 确定性三队选材与双轨读法（人工覆盖/直接命中优先级/deep 优先/无命中 light/news 强制）、独立资讯按 news 展示、仅题录不入简报、直接命中项不被 explore 补位、同 work 去重、更正不阻塞、撤稿排除并警示历史卡、偏好修订改变选材摘要、`publish` 锁内复核快照/manifest/选材摘要、同 iid 幂等重放与冲突拒绝、同日二期需显式补发、关闭投递 outbox 0 行、失败/部分状态与 `issue_warnings` 追溯。`test_research_issue.py` 12 项 |

### 可阅读合成简报验收样例（2026-12-25，iid-demo，合成数据）

- 来源批次：`rid-arxiv`、`rid-crossref`、`rid-rss`；规则版本 `research-brief-v1`；偏好修订 1；状态 `ok`；计数 `cards=5, news=3, papers=2`；选材摘要 `3beac11f…cbc493`。
- 入选：
  1. `Synthetic research finding`｜读法 `news`｜理由 `direct`（命中“科普”）｜等级 `citation`｜来源 `mit-news`｜版本 `news:mit-news:mit-news-0001`。
  2. `Second report on the same paper`｜读法 `news`｜理由 `explore`｜等级 `citation`｜来源 `mit-news`｜关联报道不另计研究。
  3. `Working Memory and Proof Search`｜读法 `light`（高优先级 light 关注覆盖低优先级 deep）｜理由 `direct`（命中“记忆”“科普”）｜等级 `abstract`｜来源 `arxiv`｜版本 `arxiv:2612.00001v2`；同一 work 的 Crossref 正式版不重复成卡。
  4. `Duplicate Across Pages`｜读法 `light`｜理由 `explore`｜等级 `abstract`｜来源 `arxiv`（跨页重复已去重）。
  5. `No guid fallback to link`｜读法 `news`｜理由 `explore`｜等级 `citation`｜来源 `mit-news`。
- 排除/警示：Crossref 题录 `doi:10.5555/example.123`、`doi:10.5555/example.124` 与无摘要 arXiv `arxiv:2612.00003v1` 仅作资料库线索不进简报；`correction` 通知作为警示信息保留但不阻止选材；验证撤稿时后补测试确认旧期卡片 `withdrawn` 警示；有直接命中论文不进入 `explore` 补位。
- 模型与外部请求：0。

## 命令与结果

| 检查 | 命令 | 实际 | 结果 |
|---|---|---|---|
| B2 定向 | `coretest 'test_research_*.py'` | 76/76 OK（A1 13、B1 4、D1 12、C1 14、A2 5、A3 4、C2 13、D2 12） | passed |
| Core 全量 | `coretest 'test*.py'` | 174/174 OK | passed |
| Hermes | `python3 -B -m unittest discover -s ops/hermes` | 20/20 OK | passed |
| 隔离回环 | `webtest tests/core-loopback.test.mjs tests/feed-loopback.test.mjs` | 4/4 pass（本机 127.0.0.1 随机端口） | passed |
| 设计合同演练 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-contract-check.py` | 通过（非产品验收） | passed |
| 差异检查 | `git diff --check`；`git status -sb -uall` | 无空白错误；工作区干净 | passed |

## 未运行项与边界

- 未实现 34/35/36 文档对应内容（命令外壳、阅读服务、WSGI、Web、导航、模型导读、定时任务、真实投递）；未访问真实来源，未调用模型，未修改 Hermes/飞书/真实 vault，未部署生产。
- A3 升级与恢复仅在合成 v4 副本上验证；未迁移任何真实数据库，未自动升级运行中的真实库。
- 科研命令真正重放留待 34；当前仅证明科研回执/阅读批注内容与 v5 表保真。未做真实设备、浏览器验收。
- 已知残余：合成 Crossref 夹具最初含 `update-to` 的 correction 通知，本文档样例中作为警示保留；验证撤稿后补测试已确认旧期卡警示；`issue_warnings` 为后续读取接口预留。

## 回退

- H1–H3 为纯函数修补，回退 `1e653f7` 即可，无数据库影响。
- A2/A3 只影响新库/显式维护路径；有写入后不可直接回切 v4 覆盖，需停写、保留新库并按 31 备份恢复流程处理；未执行任何自动升级或生产迁移。
- C2/D2 为新模块与测试，回退 `5efb604` 不触及既有 15 表与历史迁移。
