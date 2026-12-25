# 26｜B1c 正式设计：信息流读取、个人状态和申请笔记预览

2026-12-25 · 设计基线 `main@165fccb`，产品方向已定 C + C，技术实现待批。配套 [25 体验与原型](25-b1c-experience.md)、[27 代码计划](27-b1c-plan.md)、[23 B1b](23-b1b-data-design.md)。[A1c 与 B1b 报告](2026-12-25-a1c-b1b-verification.md) 是实施者自测；T6 部分通过，未做联合独立验收。此处不重做 B1b 导入或启用生产。

## 1. 所有权与上线分层

```text
/discover → 同源 Next 路由 → 固定的 Core feed 服务 → SQLite 当前版
    │                            ├─ 只读：公告、报告证据、个人状态、已确认职位、回执
    └─ 纯客户端文本预览           └─ 写入：feed_user、feed_intent、position、feed_receipt
        由本人决定是否带去 Obsidian
```

- B1b 独占 `feed_run/item/revision/observation/issue`；B1c 不触发采集、重排序号或改通知。个人状态与岗位不写入 S2，日记引擎不接管 Core 回执。`application_ref` 本包只读计数，不创建、更新或删除。`archive_ref` 不复用为回执，更新阅读状态时必须原样保留。
- **先读后写**：隔离 v3 读模型 → 只读 API → 只读页面 → 补齐迁移保护与候选 v4 → 用户命令和申请预览。只读模式不允许显示可操作的保存按钮。若不同意新迁移，可先验收只读版，不能以 localStorage 替代回执或跨设备状态。
- `FARM_FEED_ENABLED=1` 才启用探索；`FARM_FEED_WRITE_ENABLED=1` 且读开关、读写配置齐备才显示写操作。默认均关，与日程、extras、模型无关。仅服务端读取 `FARM_CORE_BASE_URL` 及拟新增 `FARM_FEED_READ_TOKEN` / `FARM_FEED_WRITE_TOKEN`，不向前端返回 URL 配置或密钥。只读启用不要求写令牌。缺读配置显示未配置；开关关闭不挂载导航、不预取、不向 Core 请求。生产发版、导航变更与真实身份另批。
- 日程、捕获、退出始终可用。禁用 B1c 或停止服务不删除数据；已有未决时先停新写并保留只读核对路径，再停读。真实来源需要单独解决 [23](23-b1b-data-design.md) 封套，不把 UI 刷新变成“重新检索”。

## 2. 查询语义与数据类型

工作区为单人，服务端按北京时间 UTC+08:00 取 `asOfDay`，不接受浏览器传入今天。每次读取 `connect(root)` + `BEGIN` 一致快照；读取后立即关闭，事务内不访问网络。`itemId/seq` 用十进制正整数字符串传输，最大 2^63−1，避免 JS 精度损失。版本、计数是非负安全整数，`sourceRevision` 从 1 起，`userRevision` 无行时为 0。

```ts
type Intent = 'none'|'interested'|'investigate'|'intend_apply'|'not_now'
type Group = 'due'|'changed'|'fresh'|'later'
type ReadState = 'unread'|'read'|'later'
type Delivery = 'unknown'|'sent'|'failed'|'skipped'
type Batch = {runId:string;seq:string;reportDay:string;importedAt:string;
  status:'complete'|'partial'|'failed';delivery:Delivery;ok:number|null;total:number|null;
  observed:number;inserted:number;revised:number;reported:number;issues:number}
type Job = {itemId:string;sourceRevision:number;userRevision:number;saved:boolean;readState:ReadState;intent:Intent;briefGroup:Group|null;
  title:string;org:string;city:string|null;todayMention:boolean;firstSeenDate:string;
  deadlineKind:'date'|'long_term'|'until_filled'|'unknown';deadlineDate:string|null;
  changed:'earlier'|'later'|'other'|null;positionCount:number}
type Page = {asOfDay:string;snapshot:string;latest:Batch|null;lastUsableAt:string|null;
  todayMentions:number;savedDeadlineChanges:number;briefCounts:Record<Group,number>|null;matched:number;items:Job[];next:string|null}
type Detail = Job & {asOfDay:string;snapshot:string;sourceUrl:string;verifiedAt:string|null;
  deadlineRaw:string|null;previousDeadlineRaw:string|null;changedOn:string|null;
  evidence:null|{reportDay:string;line:number;city:string|null;requirement:string|null};
  positions:{positionId:string;label:string;hasReference:boolean}[]}
type Receipt = {operationId:string;itemId:string;appliedRevision:number;positionId:string|null}
```

**可解释读模型**

1. 以 `feed_item` 当前修订为主，按 `(item_id,revision)` 连 `feed_revision`，LEFT JOIN `feed_user`；职位先按 item 聚合，不能把计数乘以职位数。`latest` 为最大 seq 批次（含失败），`lastUsableAt` 为最近非 failed 的导入时间，部分覆盖要明示。`reportDay` 是报告自然日，`importedAt` 是入库时刻，均非公告核验时刻。`verified_at=NULL` 写“未独立核验”。
2. 今日提及＝当天所有非失败批次中有 `evidence` 的去重 item_id。**可以提及过，但没有当前版本的有效要求**。城市和要求只取当前修订最近一份非空证据，不跨修订补空；在详情展示其日期与行号。上一版截止值来自 `revision-1`。两版日期均有效才算提前或延后；原文变化但不可比为 other。`savedDeadlineChanges` 仅统计当前已收藏、现版对应 `report_day=asOfDay` 且截止原文发生变化的公告，不称“你收藏之后发生变化”，因为没有收藏历史时间依据。
3. 最近更新按 `max(当前版本产生 seq, 当前修订最后有效证据 seq)` 降序，再 item_id 降序。**不是**按累计台账最后重复出现的时间。七日筛选 `0 ≤ deadlineDate - asOfDay < 7 天`；截止优先按未过期日期升序、非日期、已截止日期降序，组内再用最近更新。城市严格匹配，关键词对标题/机构/当前要求分别做 NFC、trim、casefold 后子串匹配，`%` 和 `_` 是普通字符。先全量筛选排序再分页。
4. 分页默认 15，最多 20。`snapshot` 为固定编码 `(格式版本, asOfDay, 最大来源 seq 或0, 最大个人回执 seq 或0)` 的摘要；v3 只读阶段个人值为 0，禁止并发修改个人表。`next` 编码 `{snapshot,queryDigest,offset}` 的受限 base64url，校验结构、正整数范围和规范查询摘要；它不是身份凭证。下一页或详情指定快照已过期返回 409，丢弃游标，提示重新加载，不拼接两次版本。读模型仅以受控写者为前提；维护恢复后清旧会话与游标。逐页追加由用户点击触发，不预抓全库到浏览器。
5. 初版最多投影 10000 个当前公告，查询取上限+1 检测；超限、损坏载荷或断链报不可用，**不截断伪造完整结果**。合成 5000 公告及多批观察做预算验收；若开销过大改为 SQL 端聚合或独立索引，先评审再提高限额。城市筛选首版为文本精确输入+待核验选项，不从当前页推断完整城市集合；原型固定选项仅代表示例。

### 2.1 C + C：简报与意图合同

- 默认 `view=brief`。`intent` 是公告级单值：`none` 未标记、`interested` 感兴趣、`investigate` 需要进一步调查、`intend_apply` 有意申请、`not_now` 暂不考虑。独立于 `saved`、`readState`、职位和笔记。正向意图或收藏即关注，但 `not_now` 优先，简报内完全排除。非简报视图不隐藏，筛选暂不考虑时从简报切换到全部。意图既不推断自阅读，也不改变申请状态。
- 用 [25 §4](25-b1c-experience.md) 顺序将每条公告映射到首个满足的组。`due` 为关注且明确七日内；`changed` 为关注且有上一修订、当前版本的来源报告日等于 `asOfDay`、标题/机构/截止原文之一变化（只校正首次发现日不算）；`fresh` 要求 `firstSeenDate===asOfDay`；`later` 只看 `readState=later`。其他为 null。冲突标签仍可见；按修订证据显示改动，不假定收藏时刻或已投递。没有独立可靠批次时保留可核对的临期和待读，覆盖警告优先，不能显示“没有新机会”。
- 简报在同一读事务先应用关键词、城市、截止、意图，再归组并计算 `briefCounts` 四个非负计数，最后应用单组选择和分页。未选组时四数之和等于 `matched`，选组后 `matched` 等于 该组数；切换组不改变其余三个数。`todayMentions` 仍为独立全局统计，不受过滤和隐藏影响。简报固定组序，临期按截止升序，其他按最近更新，各组用稳定 ID 破同分。分组与意图变化重置 cursor；普通视图 `briefCounts=null`，`briefGroup` 仍可用于解释。无模型评分、无额外推送、无隐式命令。
- v3 不引用不存在的表，意图读作 `none`；候选 v4 新增 `feed_intent(item_id PK → feed_user, intent)`。无行等价未标记，清空只删这张表中当前项，保留个人版本和回执。仅 v4 开放个人写入，v4 关闭写权限仍应读真实意图。旧 `feed_user` 表不加列，避免破坏 B1b 的五列插入及历史迁移。维护索引和回执一起纳入备份与恢复。

## 3. 路由和访问边界

保留 [05](05-architecture.md) 的读写分离。Next `/api/feed` 对应 Core `/v1/feed`，其余后缀相同；仅下列固定映射，禁止通用转发路径。Core `make_feed_app(root,authorize,clock)` 复用 0b 的身份注入方式，独立回环测试，不改 `today_app` 的默认入口。

| 浏览器入口 | 输入 / 成功返回 | Core 范围 |
|---|---|---|
| `GET /api/feed` | `view=brief/all/today/saved/later`，`group=due/changed/fresh/later` 仅简报可选，`intent` 取上列枚举，`sort=recent/deadline` 仅普通视图可选，`q` ≤64 字符、`city` ≤40，`unknownCity=1` 与 city 互斥，`due=week/future/filled/long/unknown/past`，`limit`、`cursor`；均可省略 → Page | `feed.read` |
| `GET /api/feed/{itemId}` | 仅可选 `snapshot` → Detail；直接深链可省 | `feed.read` |
| `POST /api/feed/{itemId}/state` | 下列 save/read/intent 命令 → Receipt | `feed.write` |
| `POST /api/feed/{itemId}/positions` | 下列 position 命令 → Receipt | `feed.write` |
| `GET /api/feed/operations/{operationId}` | 无参数 → 原 Receipt，查不到为 `404 RECEIPT_UNKNOWN`，绝不补写 | `feed.read` |

- Web 先 `guardApi`，变更含 `{mutation:true}`，再开关、路径、参数、访问上游。Core 独立查范围，`today.read`/`schedule.write` 不替代 feed。固定方法、枚举和字段白名单；拒绝陌生、重复字段、布尔冒充整数、非法日历和无效编码。服务返回结构由 Web 重新验证，核对资源 ID、快照及枚举，禁止原样转发异常。每条响应含 `private, no-store`，不进入 SW、离线队列或本地存储。
- 查询字符串只发给受控同源接口和 Core，不放进页面深链、分析事件、日志或错误信息。运行时如无法避免访问日志保存搜索词，**禁用关键词查询再评审**。限查询编码 4096 字节、游标 512 字节；POST JSON 限 4096 字节，读流时计数。客户端单次读取上限 128 KiB、总预算 1500 ms、无自动重试；POST 3000 ms。上游禁重定向、不转发浏览器凭据。Web 自身 401 与上游身份异常区分，上游 401/403 不触发用户登出。
- 400 `INVALID_INPUT`；401/403 本站会话/权限；404 `ITEM_NOT_FOUND` 或 `RECEIPT_UNKNOWN`；409 `SNAPSHOT_CHANGED / REVISION_CONFLICT / OPERATION_CONFLICT / POSITION_EXISTS / POSITION_LIMIT`；413 `TOO_LARGE`；503 `FEED_DISABLED / FEED_UNCONFIGURED / FEED_UNAVAILABLE`。写已发出后超时、断连、无法确认的 5xx、异形回执一律进入待核对。GET 失败只提供“重新读取”，不假报没有公告。

## 4. 人工动作与回执

```json
{"operationId":"2fc01615-cc12-40af-8b32-a71042f976fd","baseRevision":0,"sourceRevision":2,"action":"intent","value":"intend_apply"}
```

- `itemId` 仅取路由。`baseRevision` 是用户集合版本，**不是**来源版本；`sourceRevision` 为操作所见来源。`intent` 只接收 §2.1 规定的字符串，`none` 表示清除；`save` 只接收 bool 目标值，非 toggle；`read` 只接收 `unread|read|later`。收藏与阅读独立，打开详情或跳原文不自动已读。移出稍后读回到未读，标已读直接离开队列。用户状态在重采后不删除、不重置。
- `position` 值为本人核实的原文职位编号或区分明确的名称，NFC 去首尾空白，1–64 字符，无控制/换行；同公告内 `manual:` + 原值严格唯一，最多 12 条。对话框先显示公告、职位、不会创建申请的说明，再明确确认。新 `position_id` 由 Core 生成 UUIDv4。撤销、重命名和合并位置可能破坏手写引用，**本版不做删除**，确认前可修改取消；如需常规纠错，优先在写入放行前补独立更正方案。旧的不认识的 key 只读，不替用户关联。
- 每次新命令以 `feed_user.revision` 为本公告个人聚合版本（含意图修改、清除及职位新增）。每次有效的新意图递增一次，同请求重放则不变。`feed_receipt` 追加业务回执，避免重用 `schedule_receipt` 或 Git 的 `operationId`。同一事务先核对已有 ID 和规范摘要，命中先返回原结果，再考虑基础版本；异内容冲突。无回执时核对两个版本，写用户状态、可选职位和回执，异常一起回滚。回执仅证明那次操作，历史重放后必须回读当前状态，不回填过时收藏值。
- 工作区内存控制器保存一个未决动作，锁住新的 feed 写，不锁日记、捕获或只读浏览。路由切换保留 ID、命令和提示，确认中不可连点。核对只 GET 原 ID。404 留未决并允许再查，不等于“可安全重发”；明确 409 后重新读并让本人重确认。成功但回读失败显示“变更已确认，列表待刷新”。硬刷新不承诺跨会话恢复，不自动重放；重进先读最新状态。禁止把 feed 操作塞入类型限定为 Git `OperationKind` 的注册表。

## 5. 笔记边界、统计和异常

- 只为一个明确的、已持久化的手工职位生成纯文本预览，前置核对最新详情与位置关系、`sourceRevision/userRevision`、快照；失配阻止并刷新。`type: research-application`、`position_id`、`source_url`、明确 `city/deadline` 或 null、`application_status: null`、`next_step: null`。序列化为安全单行 YAML 标量，只显示只读 textarea，不解释来源 HTML 或模板；点击时才复制，失败可手工全选。不自动创建/覆盖文件，不打开私人 URI。`hasReference=true` 提醒已关联，禁止第二份新建预览；false 只表示“未见已索引引用”，不能断言无人工笔记。调用端无任意路径输入。
- 来源 URL 只允许明确合法 HTTP(S) 且不含用户信息，展示域名和原始链接；未通过显示待核验、不开链接、不生成可用预览。仅本人点击后在新标签打开，`rel="noopener noreferrer"`，无预取、无服务端抓取。源文、链接、职位名、批次数据均当作文本。
- B1c 展示匹配公告、日内提及、已确认职位、已收藏公告的截止变化；按公告独立计数。**实际投递数暂不展示，不能写成零。** 申请进度属于 [09](09-vault-layout.md) 中 `Projects/科研助理申请/岗位/*.md` 及 `type: research-application`。后续单独批准只读索引和人工状态字典后再按独立申请去重；无 ID、歧义和冲突单独列出。统计摘要路径和 S2 写入需要另批。B1c 不实现笔记双向同步。

| 输入状态 | 首屏与操作 |
|---|---|
| 空库 / 旧报告 | 尚未同步 / 明示报告日，不能称今日零新增 |
| 最新批次失败 | 显示本次失败与上次可用时间；先前同日报告的可靠提及保留，标注历史证据 |
| 部分覆盖、未知来源数、缺报告 | 展示已知项和原因；未知写“覆盖未知”，不用 0/0 |
| 当日最新 complete，日内可靠提及 0 且最新 reported=0 | 明确日报无新增，与筛选结果为空、累计台账为空不同 |
| 飞书失败 | 单独提示，不隐藏信息或触发重采 |
| 服务中断、断网、超时 | 无缓存则不可用；内存旧列表标最后成功读取时间，只读、禁变更，重连手动刷新 |
| 本地同步失败但无新回执 | Core 无法得知外部任务结果，仅可显示最后可见批次，不能宣称同步正常或猜测失败原因 |

## 6. 待批准的技术取舍

选择独立候选 v4 回执表与意图表而非复用 `core_meta` 或把写状态存在浏览器。理由是 v3 有用户表却没有个人命令的耐久回执；重试职位确认时不能仅凭名称判定第一次是否提交。实施前复核 `VERSION` 和 v3 备份恢复；若已有 v4 或 F4 通用回执落地，停下重新评估，不能并行抢版本。只读与写入分两次批准，最终验收见 [27](27-b1c-plan.md)。
