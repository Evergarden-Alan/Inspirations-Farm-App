# 23｜B1b 岗位信息流：批次、公告修订与个人状态的数据设计

2026-12-24 · **正式设计，待评审；不是实施或生产授权。** 基线 `main@e382b30`，B1a 已在库，Core-0a 当前为 v1；[22 T2](22-a1c-plan.md) 的 v2 尚属计划。执行入口：[24 代码级计划](24-b1b-implementation-plan.md)。依照 [02 §B](02-contracts.md)、[05 数据分区](05-architecture.md)、[09 申请记录](09-vault-layout.md)、[14 §4](14-core0-architecture.md) 与 [V13](04-acceptance.md)。

## 1. 交付什么

让系统能回答三个不同的问题：**今天的报告提到了什么？上一次看到这条公告时它写了什么？我本人为它做了什么？** 前两个问题由带来源的批次记录回答，第三个问题不能由采集器推断。

- 保留 Hermes 的招聘检索、累计去重台账和飞书发送。B1b 不增加 cron、抓取、模型、接口、页面或投递逻辑。即使应用关机，也没有一步需要 Hermes 等待 Core 返回。
- 只接收临时目录中的合成 `seen_jobs.json` 与 `digests/YYYY-MM-DD.md`。不读取真实文件或飞书，不连接服务器、不写 vault。测试目录与 Core 数据目录为两个独立私有目录。
- 选用现有 Core SQLite 单写入口。拒绝两种捷径：把累计台账整份当作每日新增；把个人收藏、申请进度塞进来源 JSON 或让机器每天重写申请笔记。第一种会夸大机会数，第二种会丢掉人工决策。
- 本包可验收的是**本地数据可靠性**。B1c 才做列表、筛选、状态命令、实际职位拆分和申请笔记预览；真实源提取、生产读取和真实飞书关联另外授权。B2 不在此处预建论文业务。

### 一个必须跑通的例子

| 批次 | 已验证的累计台账 / 对应日报 | 本次入库 / 修订 / 日报匹配 | 解释 |
|---|---|---|---|
| 101 | A 首见 12-20、B 首见 12-24；12-24 日报只有 B | 2 / 0 / 1 | 首次同步 2 条，不是今天新增 2 条 |
| 101 重放 | 完全相同 | 返回原回执 2 / 0 / 1 | 数据净增 0；调用者不得累加回执 |
| 102 | 12-25 A 改截止日，B 未变；日报写新增 0 条 | 0 / 1 / 0 | 改截止日值得关注，但不是新公告 |
| 103 | 有效来源 1/2，只有 B 与一条坏行；通知失败 | 0 / 0 / 按实际匹配 | A 仍在；显示部分覆盖与投递失败，不显示“没有机会” |
| 104 | 来源全失败，残留台账仍含旧 A、B | 0 / 0 / 0，状态 failed | 只记录失败，禁止靠残留内容更新来源 |

如果 A 对应两个明确职位，用户只给其中一个建了申请笔记：总公告 2，已拆分职位 2，未拆分公告 1，申请记录 1，是否投递还得看人工记录。四类数字不相加。

## 2. 来源合同与可信顺序

**先区分现状和新协议。** 旧台账是累计快照，顶层 `updated, items`；日报仅覆盖部分链接。没有证据说明旧文件具有稳定 run ID、覆盖分母、顺序或投递回执。文件名、修改时间、`updated`、飞书到达时间和抓取时间都不能替代顺序。没有独立批次凭据的历史样本，最多做不入库的 B1a 预览；禁止按找到文件的先后自动编号。

### 2.1 合成封套 `Seal`，来源固定 `jobs-v1`

| 属性 | 含义及约束 |
|---|---|
| `run_id` | 一次来源运行的稳定标识 `job-[A-Za-z0-9_-]{1,60}`，全局唯一。重试复用；不是每天只能运行一次 |
| `seq` | 来源发布的正整数 `< 2^63`，不接受布尔值。可跳号；是新旧的唯一依据，不以缺号推断中间零新增 |
| `day` | 报告覆盖的北京时间自然日 `YYYY-MM-DD`，不套用今日工作台的 04:00 逻辑日。允许同日报日有多个批次，纠错仍须更高序号 |
| `ok, total` | 本轮成功检查的来源数、计划检查的来源数；两者均未知用 `(null,null)`，否则 `0 ≤ ok ≤ total ≤ 10000` 且 `total > 0`，不是公告条数 |
| `delivery` | 封存时飞书状态 `unknown / sent / failed / skipped`，没有凭据即 unknown。不是用户提交申请状态 |
| `ledger_hash, report_hash` | 两份原始字节的 SHA-256 小写十六进制，报告声明缺失用 null。非空却读不到或摘要不合是同步失败，不可擅自降级为缺失 |

封套由**隔离测试生成者**在读取前封存，与文件版本绑定。摘要只能证明读到的是声明的那一对字节，不证明出自可信来源。未来真实适配器须证明同一运行的最终输出、可靠序号、稳定 ID 与文件发布边界，再评审接入；不能把读到的两份最新文件临时拼在一起给自己盖章。不得为满足此设计擅改现有 Hermes 任务。

`fingerprint = SHA256(UTF8(排序紧凑 JSON(["jobs-v1", asdict(seal)])))`。包含原始文件摘要、顺序、覆盖和封存时投递状态；无本地导入时钟。空白变化也按异内容处理。封存后的投递补报或重试不修改原封套、不重新导入，由后续独立通知记录按原 `run_id` 关联。已提交批次的数据纠正必须另发新批次；不能复用 run ID 变更内容。

### 2.2 受控输入与归一化

1. 测试进程提供自有且目录结构不被并发替换的私有临时根，只按固定文件名读普通文件。拒绝相对路径、链接、多硬链接、Git/vault 内路径、读中替换和超限。台账 ≤4 MiB、≤5000 行，日报 ≤512 KiB。无外部任意路径参数、目录扫描、外链访问或写回。真实目录的权限、并发发布、脱敏与退回机制不由测试读器承担。
2. UTF-8 严格 JSON，拒绝重复键、错误顶层、越界、损坏编码。`merge_ledger({}, document)` **只取本批有效 URL**；不能把历史映射塞进去再统计返回长度。沿用 [08](08-b1a-import-plan.md) 去两端空白后的精确 URL 键，保留 query、fragment、大小写、顺序。相同重复折叠；同批不同内容整组隔离；其他有效邻行可写。`issues` 是问题数而非丢弃行数。
3. B1a 有效项中 URL/标题/机构/截止上限分别 2048/512/256/256 字符；控制字符、越界和晚于报告日的首次发现日期视为整包不满足本协议，拒绝发布。`saved`、备注、进度等额外字段不进入业务载荷。来源文本仅作数据，未来展示须转义，不能当作指令或主动访问 URL。
4. `firstSeenDate = min(已知最早日, 本批来源日)`，允许更早证据纠偏。`first_seen_at / published_at / verified_at` 没有明确时刻就为 NULL，不补午夜，不把导入等同核验。`imported_at` 是本机有时区的 UTC 时刻；没有外部运行起止证据时 `started_at / finished_at` 留空。
5. `deadlineRaw` 保留 B1a 原文（去两端空白）。严格有效 ISO 日期 → `date + deadlineDate`；“长期/长期有效” → `long_term`；“招满即止” → `until_filled`；空、相对时间、无年份或不可判定 → `unknown`。只对 `date` 与展示当天的北京时间日期比较；早于当天才称“按公告日期已截止”，不宣称其他公告仍在招。不要持久化会随日期过期的布尔标志。

### 2.3 日报是当批证据，不是公告主版本

**本包只承诺以下合成格式**，不声称现网 Markdown 与其相同。故意要求完整年份、块数和明确字段，不从混排标题猜城市或岗位。

```text
科研助理日报 2026-12-24 新增 1 条
1. 示例研究组 — 科研助理
城市：甲市
关键要求：数据分析
来源：https://example.invalid/ad/1
```

- 头部日期等于 `day`，整数 N 和连续编号的四行块数一致；零条只有头部。缺失、乱码、错日、截断、结构不认识：不使用任何块，台账可独立部分成功。原文件摘要不符则连台账也不写。
- 只匹配同批有效台账中**精确且在日报只出现一次**的链接。不回查历史猜测；重复链接的所有块都不绑定，未匹配仅留问题，其他可独立定位的块可用。只收明确标注的城市和要求，空/未知/过长字段为 null 并记问题。块起始行号从 1 起；`0` 表示整文件问题。
- 证据 `{line,city,requirement}` 附在 `(run_id,item_id,revision)` 的观察上，不复制整份日报，不覆盖台账标题或截止日期。B1c 默认取**当前修订**最近一次有证据的观察（按 seq），标注对应日期，空字段显示待核验，不拼接不同报告补空；旧修订证据仅供历史查看。日报没有列出旧链接是正常的。

## 3. SQLite 模型与所有权

[24 J4](24-b1b-implementation-plan.md) 给出逐条 DDL。相对于 [05](05-architecture.md) 的逻辑模型，`feed_item` 仅保存稳定身份与当前修订指针，标题及 payload 从 `feed_revision` 连接取得，不维护两份当前正文。只支持 job，论文跨来源去重由 B2 单独设计。

| 表 | 键、职责与约束 | 谁可写 |
|---|---|---|
| `feed_run` | PK run_id，唯一 `(source,seq)`；封套摘要、来源日、覆盖、状态与不可变结果。最大已提交 seq 即水位，不维护第二份游标 | 导入仅 INSERT |
| `feed_item` | 整数 item_id，唯一 `(kind,source_key)`，`source_url=source_key`。延迟复合外键确保提交时当前版本存在 | 导入新增、CAS 推进 revision；不删除或 REPLACE |
| `feed_revision` | PK `(item_id,revision)`，唯一 `(item_id,run_id)`。来源载荷含 sourceKey/sourceUrl/title/org/firstSeenDate/deadlineRaw/deadlineKind/deadlineDate。初始 1，规范载荷变化才 +1 | 导入仅 INSERT，旧版不改 |
| `feed_observation` | PK `(run_id,item_id)`，复合外键绑定确切版本；每批每个有效 URL 至多一行，evidence 可空。索引只覆盖有报告证据者 | 导入仅 INSERT |
| `feed_issue` | PK `(run_id,part,line,code)`；ledger: fields/date/url/conflict；digest: missing/encoding/header/structure/duplicate/unmatched/city/requirement | 导入仅 INSERT，不记原始行 |
| `feed_user` | PK item_id；saved、read_state、revision、archive_ref；无行代表还没操作 | B1b 只建隔离表，测试种哨兵；B1c 人工命令 |
| `position` | PK position_id，唯一 `(item_id,source_position_key)`，来源内明确标识或人工拆分 | 同上，导入不生成默认职位 |
| `application_ref` | PK application_id，position_id 外键，唯一 note_ref，indexed_revision。仅存引用，不存人工进度或备注副本 | 同上，未来经批准重建引用 |

申请笔记以 `Projects/科研助理申请/岗位/*.md` 且 `type: research-application` 为准。`application_status / next_step / 备注` 始终由本人管理；缺 `position_id` 的笔记标未关联，不凭标题或同一公告 URL 绑定。统计摘要另存、可重建，不能覆盖申请看板。B1b 不读取笔记，用引用哨兵证明写集合隔离，不冒充真实 Markdown 保护验收。

**增长策略。** 令 N 是单批有效 URL，R 是修订数；单批增加 N 个轻量关联、R 份新载荷及有限报告证据，不重复存 N 份正文。关联总量仍随各批 N 之和增长，并非无限免费；测试记录库大小、锁持有时间及恢复成本，超限整批拒绝，不截断、不擅自删历史。长期保留、压缩与归档需另案，不能因清理去掉回执导致旧批次再执行。

## 4. 事务、状态和重放

```text
固定输入 → 封套与文件校验 → B1a 纯合并 + 日报证据
  → 一致读快照：已知 run 优先 → 水位 → 逐项读取基础修订 → 算好变更与回执 → 关闭读连接
  → Core.write / BEGIN IMMEDIATE：再查 run → 再查水位 → 插入 run
  → 新建身份或按旧 revision 比较更新 → 新版本 → 观察 → 问题 → COMMIT 后返回
```

- **先查身份，再查顺序**：同 ID 同摘要即使已经有更高水位也返回原回执；异摘要 `run_conflict`；不同 ID 且 `seq ≤ max(seq)` 为 `stale_sequence`。并发写者在第一次读取后抢先提交时，若新批仍有资格但基线已变，返回 `retry_snapshot`，重读重新计算，禁止应用旧差量。不能把两次回执的 inserted 加起来当统计。
- 所有文件读取、摘要、日报解析、旧值合并在写锁外；写事务不调用网络、Git、模型或 Hermes。异常全回滚；锁等待沿用 Core 默认 1 秒，调用者只可重放相同封套，B1b 不做无限重试或自动补发。提交结果不明时同 ID 同内容核对，不能另造 ID。
- 已封存的合法运行即便 `failed` 也记录回执并前进水位，避免晚来的旧数据覆盖；恢复须更高序号。缺文件、错误外壳、未封存、摘要不合、I/O 或事务失败是**同步未提交**，没有新回执/水位，重试同一原件；不能拿旧成功批次冒充今日成功。过时或冲突也不写失败记录。

| 优先级 | 条件 | 结果和后续展示约束 |
|---|---|---|
| 1 | 无法校验或无法提交 | 同步失败或冲突，显示上次成功时间；不得展示“0 新增” |
| 2 | 有效封套但 `ok=0`，或台账有行级错误且无任何有效项 | `failed`，无业务观察；保留旧记录与问题 |
| 3 | 覆盖未知、不完整或存在任一问题 | `partial`，可显示已知项及原因；不能保证没有新增 |
| 4 | 完整、台账确为空且日报明确零条 | `complete` + `observed=0`，本批空快照；历史不删除 |
| 5 | 完整、台账非空且日报明确零条 | `complete` + `reported=0`，日报无新增；仍可有历史入库、修订 |
| 6 | 其他完整批次 | `complete`，显示匹配公告数；通知 `failed` 独立提示，不改变采集结果 |

`result = {runId,status,delivery,observed,inserted,revised,reported,issues}`。`observed` 只计有效入库的不同 URL；`inserted` 是本库新身份；`revised` 不含初次版本；`reported` 是可靠绑定数而非飞书送达数。`issues` 不是失败来源数。首见统计另按当前 `firstSeenDate` 去重，较早证据可改写历史分布；按报告日统计应按日去重 item_id，不累加重复运行。一份报告的更正是否取代前一份须有明确替代关系，未提供时标注“当日曾提及”，而非最终名单。

供 B1c 核对的只读查询（参数为报告自然日，不联个人表，不能把无行解释为零）：

```sql
SELECT r.run_id,r.seq,r.status,r.delivery_status,r.coverage_ok,r.coverage_total,
       COUNT(o.item_id) AS observed, COUNT(o.evidence) AS reported,
       COUNT(CASE WHEN v.run_id=r.run_id AND v.revision=1 THEN 1 END) AS inserted,
       COUNT(CASE WHEN v.run_id=r.run_id AND v.revision>1 THEN 1 END) AS revised
FROM feed_run r LEFT JOIN feed_observation o ON o.run_id=r.run_id
LEFT JOIN feed_revision v ON v.item_id=o.item_id AND v.revision=o.revision
WHERE r.source='jobs-v1' AND r.report_day=? GROUP BY r.run_id ORDER BY r.seq;
```

## 5. 升级、验收和暂停条件

- 单人路线 Core-0a → Core-0b → A1c → B1b → B1c → B2。**设计可先完成，迁移不能抢版本。** 候选为 v2 → v3；若 A1c 未合入、v3 已占用、表或 Core 合同改变，先改计划再审批。本包不做 v1 直升或兼容写，也不更改 A1c 的 `sN`。
- 沿用 [22 T2](22-a1c-plan.md) 的停写、备份、隔离恢复、校验、再升级副本。按表逐行核对数据、外键、完整性与实际版本，v2 四张日程表及回执不得变化。v3 备份恢复后仍能重放旧 run、拒绝过期数据、保留收藏和引用。失败不发布，保留旧库和备份；切换后若有新写，不能直接退回旧库造成丢失。生产切换不在授权内。
- [24 J0–J7](24-b1b-implementation-plan.md) 分阶段验收 V13 数据子集。真实样本结构、可信顺序、产物同批性、上游不受应用中断影响、真实投递、人工备注与进度、UI 提示、备份异机恢复均不得由模拟通过代替。
