# 2026-12-25｜B2 第一轮（A1/B1/D1/C1 纯解析）与 B1c D08 测试修正验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-25；B1c D08 测试有效性修正；B2 第一轮 A1（R01）、B1（R04）、D1（R02/R05 纯函数）、C1（R03 纯解析）；基线 `b2078ce`；B2 文档提交 `6cb14ec`；D08 测试修正 `f50171f`；B2 第一轮 `9a18f81`。只新增 `personal-core/research/` 纯函数与合成测试/夹具，未改 `farm_core`、`VERSION`、迁移、Web、Hermes 或真实数据。
- 环境：Linux；Python `3.14.10`；SQLite `3.55.0`；仅合成数据与内存/临时目录；无网络、模型、GitHub、飞书或 vault 访问。

## B1c D08 测试修正

- 原问题：`before = self.state()` 与后续比较位于 `patch.object(self, 'root', root)` 之外，实际比较的是默认测试库（`feed_receipt` 为 0），而非升级后的合成 v4 库（3 条回执）。
- 修正：`feed_acceptance_helpers.StoreCase.state(root=None, version=None)` 显式打开指定库、使用 `connect(root, version=...)` 与 `inventory(db, version)`，按表返回排序内容与表摘要；D08 明确比较升级写入后的 `v4`、备份 `saved`、恢复 `restored` 三份数据库并断言逐表数量与内容（日程规则/例外/回执、来源批次/条目/修订/观察、个人状态/意图、3 条命令回执、2 个原有职位 + 1 个新 UUID 职位、1 条申请引用）。原有恢复与重放断言保留。
- 验证：`test_d08_upgrade_backup_restore_replay` 由原来的假通过变为真实逐表比较并通过；仅改测试，未改产品行为。

| 检查 | 命令 | 实际 | 结果 |
|---|---|---|---|
| D08 定向 | `(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_feed_acceptance.py' -v)` | 11/11 OK | passed |
| Core 全量 | 同上 `-p 'test*.py'` | 126/126 OK | passed |
| Hermes | `python3 -B -m unittest discover -s ops/hermes -v` | 20/20 OK | passed |
| B2 设计合同演练 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-contract-check.py` | `design only: 5 mode, 3 blend, 15 tables, 5 rejects, 4 outbox assertions, memory copy OK` | passed |

## B2 第一轮（A1/B1/D1/C1）

| 包 | 结果 | 证据 |
|---|---|---|
| A1 身份与关系 | passed | `test_research_identity.py` 8 项：DOI 前缀/ASCII 小写/后缀标点/歧义编码拒绝；arXiv 新旧格式与完整版本号（缺版本不默认 v1、v0/前导零/非法月份拒绝）；PMID/news 命名空间；`Candidate` 不可变；`resolve` 的 new/attach/review/reject；标题相同不同 DOI 不合并；未核提及 DOI 不挂接；已核预印本边挂接；双强键冲突隔离；新闻 reports 仅正确方向折叠，反向不合并；未知目标不挂接 |
| B1 读法与配置 | passed | `test_research_policy.py` 4 项：默认值（空关注、`[0,0,100]`、10 条）；`validate_preferences` 校验 ID 唯一、NFKC/大小写折叠标签不重、terms ≤12/≤80 字、priority 1–3、mode deep/light、paused 布尔、mix 0–100 合计 100、limit 1–30、最多 64 项、未知键/bool 冒充 int 拒绝；`choose_mode` 人工覆盖优先、news 强制、同级 deep 优先、高优先级 light 覆盖低优先级 deep、暂停/无命中 light、返回 winner id |
| D1 去重/三路/证据 | passed | `test_research_rank.py` 6 项：`eligible` 排除 withdrawn/check/未授权/无展示权/未知等级，仅题录仅资料库线索，摘要/全文可入简报，相反结果仍合格；`match` NFKC/casefold 字面子串不按正则，暂停不命中；`classify` direct/bridge/explore 理由与可追溯依据（无方法依据不得升为桥接，撤稿不推）；`sort_key` 方法/结果、相关性档、更新时间降序、wid 升序且与输入顺序无关；`blend` 合同样例 `[('a',0),('c',2),('b',0)]`、去重、0 权重不补位、配比/limit 非法拒绝；`validate_blocks` 种类/长度/引用版本白名单/origin 校验 |
| C1 合成来源解析 | passed | `test_research_sources.py` 11 项（fixtures `arxiv.xml`/`crossref.json`/`mit.xml`/`pubmed.json`）：arXiv 版本 edition、摘要/缺摘要降级、DOI 仅作为 `preprintOf` 关系、跨页重复去重、坏行隔离、空 feed 与坏信封区分、DTD/实体/非 UTF-8 编码/深度/超限/错根拒绝、文本不执行标记；Crossref 题录、日期精度、`update-to` 变 `corrects` 关系、`has-preprint` 不当键、重复键/NaN/缺 status/超限拒绝；RSS 只保留来源/标题/链接/时间/GUID、不复制 description、GUID 缺省回退链接、仅 HTTPS、related DOI 变 `reports` 关系；PubMed ESearch/ESummary ID 逐一核对、缺行/坏 UID 隔离、保留 PMID 与 DOI、不采集摘要、坏 JSON/重复键/NaN 拒绝。解析器不发 HTTP、不持久化原始响应 |

## 命令与结果

| 检查 | 命令 | 实际 | 结果 |
|---|---|---|---|
| B2 定向 | `(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_research_*.py' -v)` | 29/29 OK（A1 8、B1 4、D1 6、C1 11） | passed |
| Core 全量 | `(cd personal-core && python3 -B -m unittest discover -s tests -p 'test*.py' -v)` | 126/126 OK | passed |
| Hermes | `python3 -B -m unittest discover -s ops/hermes -v` | 20/20 OK | passed |
| 设计合同演练 | `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-contract-check.py` | 通过（非产品验收） | passed |
| 差异检查 | `git diff --check`；`git status -sb -uall` | 无空白错误；工作区干净 | passed |

## 未运行项与边界

- 未做 A2/A3（v5 迁移、升级、备份恢复）、C2（每源批次/观察持久化）、D2（冻结发布）、服务/Web/导航、真实来源请求、模型调用、飞书、Hermes 任务、确定性导读生成；未切换 `VERSION` 或修改既有库。
- 未修改 B1c 产品行为、Web 或 `farm_core`；C1 仅纯解析，无网络 I/O，仅使用手工合成响应。
- 按路线图第一批停止点，至此停止，等待下一批批准（A2/A3/C2/D2 等）。

## 回退

- 本轮只新增 `personal-core/research/` 与测试、夹具；回退对应提交即可，不涉及数据库迁移或生产配置。
