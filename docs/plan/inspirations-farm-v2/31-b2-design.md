# 31｜B2 正式设计 · 科研领域、双轨阅读与发布边界

2026-12-25 · 基线 `d8af9e6`，设计候选，未批准迁移、生产访问或上线。[需求](28-b2-research-brief.md) · [来源](29-b2-sources.md) · [体验](30-b2-experience.md) · [门禁](32-b2-roadmap.md)。下列字段和限额为首版合同，变更需更新契约测试。

## 1. 结构选择

| 方案 | 影响 | 决定 |
|---|---|---|
| 把 feed 表扩成通用表 | v3 的 `jobs-v1/job/source_key=source_url`、职位外键、岗位日报、v4 意图和排序都要重建，DOI 不是岗位 URL | 不选 |
| 单独 SQLite 文件 | 不改 v4，但需新连接、健康、备份和双库恢复；跨库一致性更难说明 | 仅在独立生命周期成为硬需求时再评 |
| 同库独立 `rs_*` 表 | 沿用私有目录、单写、同一份恢复点，不重建岗位；须显式升级与全回归 | **选用**。模型/网络工作不占写锁，领域回执分开 |

```text
获准的固定源 → 有界读取 → 原始响应在内存解析 → 归一/校验 → 每源批次 + 观察 + 版本
                                                ↓
本人关注与配比 → 选题与读法 → 冻结一期简报 → 私有 WSGI → Next 同源代理 → 探索
                 已获准的导读 ↗              ↘ 本期投递箱 → 获准后飞书
研究问题、阅读书签、批注 ← 带版本与回执的独立命令 ← 本人明确操作 → 笔记预览
```

Core 唯一写者；Hermes 最终只调用批准的固定作业入口，不能直接改 SQLite 或用户判断。GitHub/Obsidian 为正式笔记权威端。Web 不持有来源密钥，不直连 Core、论文供应商或模型；GET 不拉新、投递或写状态。服务启动不自动升级。原有日程、岗位、vault 写入各自保持独立。

## 2. 候选迁移契约

仅当执行时仍为 v4 且 B1c 门禁与迁移审批已过时使用 v5。以下为可以在空内存库验证的**追加 DDL**，不能直接给线上库执行。文本业务 ID 用服务端 UUID；外部 ID 经类型归一后只进 `rs_key` 或明确的元数据字段。时间为固定格式 UTC 秒，简报日为上海自然日，与 A1 04:00 不混用。`*_json` 严格按下文校验，拒绝重复键、非有限数、未知字段、超限；不依赖 SQLite JSON 扩展。新表空库无种子，缺省偏好是只读投影。

```sql
CREATE TABLE rs_work(wid TEXT PRIMARY KEY NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('paper','news')),created TEXT NOT NULL);
CREATE TABLE rs_key(ns TEXT NOT NULL CHECK(ns IN ('doi','arxiv','pmid','news','source')),value TEXT NOT NULL,wid TEXT NOT NULL REFERENCES rs_work,PRIMARY KEY(ns,value));
CREATE INDEX rs_keys_by_work ON rs_key(wid);
CREATE TABLE rs_run(rid TEXT PRIMARY KEY NOT NULL,source TEXT NOT NULL,scope TEXT NOT NULL,started TEXT NOT NULL,ended TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('ok','partial','failed')),watermark TEXT,digest TEXT NOT NULL,report_json TEXT NOT NULL,CHECK(status='ok' OR watermark IS NULL));
CREATE INDEX rs_window ON rs_run(source,scope,started,rid);
CREATE TABLE rs_version(vid TEXT PRIMARY KEY NOT NULL,wid TEXT NOT NULL REFERENCES rs_work,edition TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),level TEXT NOT NULL CHECK(level IN ('citation','abstract','full')),status TEXT NOT NULL CHECK(status IN ('active','check','withdrawn')),payload_json TEXT NOT NULL,digest TEXT NOT NULL,UNIQUE(wid,edition,revision),UNIQUE(wid,vid));
CREATE TABLE rs_seen(rid TEXT NOT NULL REFERENCES rs_run,vid TEXT NOT NULL REFERENCES rs_version,PRIMARY KEY(rid,vid));
CREATE TABLE rs_relation(src TEXT NOT NULL REFERENCES rs_version,dst TEXT NOT NULL REFERENCES rs_version,kind TEXT NOT NULL CHECK(kind IN ('preprintOf','reports','corrects','candidate')),basis TEXT NOT NULL,PRIMARY KEY(src,dst,kind),CHECK(src<>dst));
CREATE TABLE rs_object(oid TEXT PRIMARY KEY NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('topic','question')),label TEXT NOT NULL,rev INTEGER NOT NULL CHECK(rev>0));
CREATE TABLE rs_pref(rev INTEGER PRIMARY KEY CHECK(rev>0),config_json TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE rs_issue(iid TEXT PRIMARY KEY NOT NULL,day TEXT NOT NULL,seq INTEGER NOT NULL CHECK(seq>0),pref_rev INTEGER REFERENCES rs_pref,created TEXT NOT NULL,manifest_json TEXT NOT NULL,UNIQUE(day,seq));
CREATE TABLE rs_card(iid TEXT NOT NULL REFERENCES rs_issue,wid TEXT NOT NULL,vid TEXT NOT NULL,pos INTEGER NOT NULL CHECK(pos>=0),reason TEXT NOT NULL CHECK(reason IN ('direct','bridge','explore')),mode TEXT NOT NULL CHECK(mode IN ('deep','light','news')),guide_json TEXT NOT NULL,PRIMARY KEY(iid,wid),UNIQUE(iid,pos),FOREIGN KEY(wid,vid) REFERENCES rs_version(wid,vid));
CREATE TABLE rs_library(wid TEXT PRIMARY KEY NOT NULL REFERENCES rs_work,rev INTEGER NOT NULL CHECK(rev>0),saved INTEGER NOT NULL CHECK(saved IN (0,1)),later INTEGER NOT NULL CHECK(later IN (0,1)),mode TEXT CHECK(mode IN ('deep','light')));
CREATE TABLE rs_read(vid TEXT PRIMARY KEY NOT NULL REFERENCES rs_version,stage INTEGER NOT NULL CHECK(stage BETWEEN 0 AND 6),light_done INTEGER NOT NULL CHECK(light_done IN (0,1)),original INTEGER NOT NULL CHECK(original IN (0,1)),finished INTEGER NOT NULL CHECK(finished IN (0,1)),notes_json TEXT NOT NULL,updated TEXT NOT NULL,CHECK(finished=0 OR (original=1 AND stage=6)));
CREATE TABLE rs_link(vid TEXT NOT NULL REFERENCES rs_version,oid TEXT NOT NULL REFERENCES rs_object,PRIMARY KEY(vid,oid));
CREATE INDEX rs_by_topic ON rs_link(oid,vid);
CREATE TABLE rs_receipt(seq INTEGER PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,digest TEXT NOT NULL,target TEXT NOT NULL,rev INTEGER NOT NULL CHECK(rev>0),result_json TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(target,rev));
CREATE TABLE rs_outbox(iid TEXT NOT NULL REFERENCES rs_issue,channel TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('ready','sending','sent','failed','unknown')),attempt INTEGER NOT NULL CHECK(attempt>=0),remote_ref TEXT,PRIMARY KEY(iid,channel));
```

- `rs_work` 是一项研究或报道；`rs_version` 是不可变的**版本快照**。`edition` 如 `arxiv:2612.00001v2`、`doi:10.1234/a`，同版题录补摘要或勘误产生 `revision+1` 和新 vid。仅与当前版摘要指纹相同才复用，A→B→A 也保留历史。观察连接 run，不把出现次数当质量。按版本保留个人判断；同一 work 的收藏/稍后/人工读法共享。首版不自动拷贝旧批注，显示“沿用旧版阅读 / 查看新版”，旧版与新版并列，修订也不假读过。
- `payload_json={title,authors,source,url,published,updated,type,review,abstract,rights,locations,language}`。标题 ≤512 字符，作者显示前 20 位并标截断，URL 只接受经验证 HTTPS 来源地址（内部可从已核 ID 生成）；保留不完整日期精度。可选值为 null；`type=preprint|conference|journal|review|news|other`，`review=unknown|verified`。`rights` 独立列出允许本地展示、模型传输、摘要转发、正文处理的范围与依据，缺省拒绝；`locations` 是已取得段落/页码及出处，不接收任意文件路径。无权保留摘要则不入库。`full` 须实际可定位且有权使用；有链接、用户自报、OA 标签都不够。没有真实全文接入的首版仅用合成 full。
- `rs_run.scope` 是公开查询配置版本与范围摘要；`report_json={pages,accepted,rejected,issues,truncated}`，问题仅位置和原因码，最多 100 条，保留总数。可另含经长度与字符校验的 HTTP 验证器 `etag` / `lastModified`，仅用于同源同范围的下一请求，不下发 Web。水位只由通过的完整范围推进，按单源单 scope 串行，拒绝比已有成功窗口更早的迟到发布。`manifest_json={runIds,status,ruleVersion,counts,selectionDigest}` 固定本期来源、算法与顺序，失败也可追踪；`status=ok|partial|failed`。历史不重排，但任何旧卡片必须叠加最新撤回/更正与权利限制，不继续展示失效导读。
- `config_json={interests:[{id,label,terms,priority,mode,paused}],mix:[direct,bridge,explore],limit}`；id 稳定 UUID，≤64 项，label 1–80 字，NFKC/大小写折叠后不重复；terms 最多 12 个非空、每个 ≤80 字，纯文本不用正则。优先级 `1|2|3` 和 `deep|light` 分开，paused 布尔。三整数 0–100 合计 100，limit 1–30。未配置时投影空关注、`[0,0,100]`、10 条；配置表单可提供可修改建议比例，不把原型 60/20/20 认作用户决定。首次新增关注时若明确关注占比仍为 0，提示“只在资料库匹配，不进入直接推荐”，提供可选配比并由本人确认，绝不自动改比例。全零或负数拒绝；暂停/取消不删对象。对象可先存在，`label` 1–120 字。`rs_link` 是人工关联，不触发关注；问题可关联多篇，多版本依据不串。
- `guide_json={matches,modeReason,blocks,origin}`，每块 `{kind,text,refs:[{vid,locator}]}`，`kind=fact|explanation|limit|question`；`origin=source|rule|model|fixture`，导读只用有权限且同一版本的片段。新闻不输出实验结论，缺材料则 blocks 可空。不保存用户观点到此。`rs_read.notes_json` 固定六个 `{text,locator}`（每项 ≤2000 字、定位 ≤120 字，可空）。进度 0 未精读，1–6 是停留点，不是答题数，`light_done` 可独立为真。机构资讯只支持收藏、稍后、关联，不建精读进度。

## 3. 身份、版本与选题算法

1. DOI 仅去明确 `doi:` / resolver 前缀与外层空白、ASCII 小写，保留后缀标点；遇含歧义编码、控制字符、空标识则拒绝或人工核验。PMID 规范十进制；arXiv 仅移除匹配完整 ID 的尾版本号；新闻使用来源命名空间 + 稳定 GUID 或精确规范 URL。普通来源 ID 也加前缀。不可用标题相似、第一作者或新闻 URL 作论文全局键。
2. 先按可信同版键定位，再查明确、单向可核的预印本关系。若新的一端尚未建档、来源关系核实且无冲突，可挂到既有 work 下的新 edition，记双方版本证据；同批先处理基础条目再处理关系。若两端已是不同 work，不搬移私人记录，保留 candidate 供人工裁决、同一候选对本期只推主项并标“可能相关”仅限有显式关系待核时；仅标题近似仍独立。不同强键命中不同 work 则隔离该行，不能改写旧身份。单独的报道可用 reports 连接，关联成功时折叠为附属来源而非第二项研究。
3. 每源请求与解析在锁外完成；按 `(rid,digest)` 幂等，冲突拒绝；一源一事务写 run、keys、版本、观察、关系与统计。坏单行隔离，部分成功不推进完整水位；全坏或信封损坏为 failed。内部异常整体回滚；另写最小失败报告，不伪装成功。批次串行；恢复时重放同 rid 不多建。外部题录与说明均作为数据，不当作指令。
4. 选题固定时间切面、已提交 run 集合与 pref_rev。先剔除失效、重复、无可信来源和已发相同版本；仅题录必须标明“线索”，不得列精读精选。来源/题型独立质量门槛见 29。再生成三类可核理由：直接命中明确词；桥接仅由人工批准的关系词典或有出处的方法关联；其余合格材料可进拓展。暂停不再作为推荐依据；非直接命中不推断本人能力。每项可有多个理由，只在其适用且非零的队列出现。
5. 每队内部按可核方法与结果、相关性档、版本更新时刻降序，最终 `wid` 升序；直接命中的默认读法见 30。每轮从尚有候选的队列中选 `mix[i]*(已选数+1)-100*该队已选数` 最大者，平局按 direct/bridge/explore。选后全队列去除同一 work。0 权重不补位，缺项允许少推。初版直读题录/摘要、规则生成“为何关注”，未经模型授权绝不伪造中文摘要。排序与模型无关。
6. 发布前核对快照未变；在单写事务中写 issue、cards、获准的 outbox。`iid` 基于一次确定的作业，重试核 manifest 与选材摘要相同则返回；同日默认只发布一期，另一期需明确补发。未启用不建投递。全部失败返回上次可用期并带旧日期；成功零结果显示本期空，不回填。模型失败不抹掉有效原文。投递读取冻结结果，撤回或失权则屏蔽相应内容。

## 4. 服务接口（同一份 JSON 跨 Python / TS）

沿用受保护 Node Route Handlers。外部 `/api/research` 对 Core `/v1/research`；只暴露以下路径。服务器配置 `FARM_RESEARCH_ENABLED=1` + `FARM_CORE_BASE_URL` + `FARM_RESEARCH_READ_TOKEN` 才可读，写另要 `FARM_RESEARCH_WRITE_ENABLED=1` + `FARM_RESEARCH_WRITE_TOKEN`。私有 WSGI 按 `research:read` / `research:write` 隔离，不复用岗位令牌，回执为读。关闭科研不影响岗位；仅开科研也可进探索。未登录先挡，禁用零请求，写禁用仍可核对。会话、变更同源检查、私有 no-store、禁止重定向、超时、严格字段校验沿用现有服务模式。

| 方法与后缀 | 入参 | 返回 / 要点 |
|---|---|---|
| GET `/` | `view=brief|active|later|saved|linked`，可选 `oid` 仅 linked；limit 1–30 默认 10、cursor | `{snapshot,latest,lastUsable,issue,items,next}`。无期为 null，latest 带 day/status/来源覆盖，issue 是实际展示期。非简报视图不受本期有无影响 |
| GET `/works/{wid}` | 可选 `vid,iid,snapshot`，校验归属 | `{work,versions,current,card,library,reading,links}`；只回当前版本可用片段及导读，其他版本为摘要索引；无所属期 card=null，使用最近一期该 work 读法或轻读 |
| GET `/preferences`、`/objects` | 后者可分页 | `{revision,config}`；`{items:[{oid,kind,label,revision}],next}` |
| POST `/commands` | 以下严格判别联合 | `200 {operationId,target,revision,action,appliedAt}`；不返回笔记正文 |
| GET `/operations/{operationId}` | 操作 UUID | 同回执；404 仅表示尚未查到，不证明写失败 |

`items` 行 `{wid,vid,title,type,level,status,mode,reason,why,saved,later,stage,finished,revision}`；`revision` 是 work 用户态 CAS 修订，非内容 revision。无本期推荐理由时 reason/why 可为 null。`latest={day,status,sources:[{source,status,accepted,rejected}]}`，`lastUsable={iid,day}`，`issue={iid,day,seq}`，无数据均可 null。`next` 为下一页令牌或 null。详情 `work={wid,kind}`，`versions` 元素 `{vid,edition,revision,level,status}`，`current` 为对应版本加可发送的 `payload`，`card={iid,mode,reason,guide}`，`library={revision,saved,later,mode}` 的 mode 专指本人人工覆盖，`reading={vid,stage,lightDone,original,finished,notes}`，`links` 元素结构同 objects 项。无用户态时投影 revision=0、空笔记、stage=0、布尔 false，读取不插行。生产禁 `fixture`。ID 不含个人文字，URL 参数不放兴趣、问题、草稿、token。每页在一个读事务中，从最新 issue、run、pref、receipt seq、版本时点和过滤条件生成不含正文的快照指纹；结构化 cursor 绑定指纹和偏移，长度有界、排序稳定；旧页 409 清游标，保留选中项及未保存输入，不拼页。上限：请求 64 KiB、响应 512 KiB；不内联 PDF，详情按版本取。

```json
{"operationId":"00000000-0000-4000-8000-000000000001","target":"work:00000000-0000-4000-8000-000000000002","expectedRevision":0,"action":"checkpoint","payload":{"vid":"00000000-0000-4000-8000-000000000003","stage":3,"text":"两组题难度可能不同","locator":"§3"}}
```

| target | action → payload（除明确可空外均必填） |
|---|---|
| `preferences` | `replacePreferences` → `{config}`，新修订从下一期选材起生效 |
| `object:<oid>` | `createObject` → `{kind,label}`，客户端新 UUID、预期 0；`renameObject` → `{label}`，不自动订阅 |
| `work:<wid>` | `setFlags` → `{saved,later}`；`setMode` → `{mode:deep/light/null}`；`setLink` → `{vid,oid,linked}` |
| `work:<wid>` 按 vid | `checkpoint` → `{vid,stage,text,locator}` 只替换该阶段；`setStage` → `{vid,stage}` 只移动书签；`setLightDone`、`setOriginal`、`setFinished` → `{vid,value:boolean}` |

所有 work 命令共用 `rs_library.rev`，不存在的用户态为 0；先查回执再 CAS，首次 upsert，其余 `WHERE rev=?`。`setFinished(true)` 需原文自报且停在第 6 步；结束后先重新打开才能移动阶段、修改记录或撤销声明。`setMode` 不动进度。关联不存在的对象返回 404；新建对象与关联两次明确动作，前者成功而后者失败时保留对象可重试。修改对象不改历史推荐理由。请求严格白名单、拒绝重复 query/JSON key、bool 冒充 int、非法 URL/ID、跨 work 的 vid。正文以 UTF-8 字节总量为最终限制，禁止部分截断后提交；长配置须在发送前显示大小错误。状态码 400 非法、401/403 鉴权、404 缺失/关闭、405 方法、409 `revision_conflict|operation_conflict|snapshot_changed|state_conflict`、413 超限、503 暂不可用。

规范化请求摘要由 Core 生成，`write()` 内同 operationId 同摘要重放原回执，不同摘要拒绝；用户态及回执同时提交。浏览器超时、响应损坏或不明 5xx 保留原命令+ID，先核对再按原 ID 重放；确认冲突后保留草稿、展示差异，本人选择后新 ID。空间级内存记录独立于 vault 的 OperationKind，切路由不丢、刷新前警告，不将私人内容存浏览器持久层。不同标签返回时重读，迟响应不得覆盖新选择。

## 5. 模型、归档、恢复

- 无模型是完整可用路径。开启前另批来源权限、模型、调用范围、单次与每日上限；未配置或余量未知则 0 调用。先按已有材料生成不含个人内容的本地预览，明确允许后才按 `vid + 片段摘要 + 任务 + 模型 + 提示版本 + 语言` 缓存。不得用阅读模式自动授权付费深读。真实调用还需独立持久预算预留/结算与超时对账方案，未批前仅注入假实现。生成失败退回原材料，不编造原话，不把第三方内容当指令。
- 阅读笔记只预览，材料与版本、可引用原句、机器解释、本人批注/判断、关联问题分区。未授权不得读取真实模板。真实归档另按 [09](09-vault-layout.md)、S2、V14 评审：受限业务路径、稳定 work 标记、重复确认定位、SHA 冲突预览，仅更新受管理块；手写段落不动。不得将 rs_receipt 当 GitHub 成功证据，跨库用回执核对，未核实不标已归档。
- 备份必须覆盖全部 rs 表和 v4；停写包括日程、岗位、定时器、投递。私有快照、完整性/FK/结构/逐表有序内容核对，先副本恢复再切指针。未写新数据前可退旧二进制+未动 v4；写入后优先关开关保新库，不能把 v4 直接覆盖 v5。恢复的 outbox 默认停发，sending 视为 unknown 先人工核对。只记耗时、条数、原因码；正文、用户偏好、查询参数与凭据不进日志。
