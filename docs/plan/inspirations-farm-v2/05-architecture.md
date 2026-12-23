# 05｜技术提案：写入归属、数据与接口

2026-12-23 · 供评审，不是已部署的拓扑。依据 [01 合并决策](01-integration.md) 和 [02 行为契约](02-contracts.md)。以下路径为拟建位置。先交付单用户版本，不做多租户、独立向量集群、实时跨设备协作或自研 Agent 框架。

## 1. 两条请求路径，只有一个应用写入方

```text
普通读写：浏览器 → Vercel Next.js（会话与业务操作）→ GitHub → Obsidian
扩展能力：浏览器 → 同一 Next.js 入口 → 个人后台 → 本地 SQLite / 已授权模型
媒体数据：浏览器 → 限用途的上传许可 → 私有媒体服务 → 校验回执 → Next.js 写引用
后台任务：Hermes → 本地只读导入适配器 → 个人后台；需要改笔记时交给同一业务写入方
```

**推荐选择**：保留 `inspirations-farm-app/` 及其 Git 读写逻辑，按 S1/S2 逐步收口。新增的 `personal-core/` 推荐为 Debian 上一个独立 Python 服务，使用 SQLite 与单写入队列。先接离线可测的纯数据模块，服务框架、依赖版本和远程入口在隔离联通测试后锁定。不要把数据库放进 Git 工作树，也不向生产 Hermes 进程注入新依赖。

- 不选「全部存 Git」：投递重试、阅读状态、预算预留和未筛选候选不应频繁改笔记。不选「全迁迷你主机」：断家庭网络不该导致在线日记不可用。
- `src/app/api/` 受控业务入口继续负责会话、请求校验和用户确认。`src/lib/` 的统一 Git 写入层独占应用产生的 Markdown 修改。**不**把 N100 当作每次写普通日记必须在线的锁服务。
- `personal-core/` 按 `feed/`、`context/`、`grants/`、`media/` 隔离业务，`adapters/` 只读 Hermes 产物。同步模块只索引已批准的文件范围及版本，不修改用户的 Obsidian 工作目录。Hermes 现有日记直写在 H1 切换前仍是外部作者，不能同时启用第二个定时写者。
- Web 到后台使用独立受控服务身份，后台逐操作核验用户、用途和资源范围；不向后台转发浏览器会话或给浏览器通用服务密钥。H1 自动写入必须有独立的狭义机器授权，不模拟用户登录。未完成该评审前只输出候选。
- 先从实际 Vercel 部署环境和手机移动网络分别验证传输，测成功、超时、拒绝和大文件中断。无可用连接时关闭远程扩展，不公开内部控制接口。个人电脑离线不是故障。

## 2. 数据分区与稳定标识

`id` 指业务 ID 而非数组位置；时间点用含时区时间，逻辑日用 `YYYY-MM-DD`；未知值为空，不用导入当天代替发布日期。下表只描述新增后台持有的数据，不复制日记正文作为第二份主记录。

| 表与主键 | 最少字段与约束 | 保留或重建规则 |
|---|---|---|
| `feed_run(run_id)` | `source, started_at, finished_at, coverage, status, delivery_status` | 一次采集一个 ID，重发通知不新建采集 |
| `feed_item(item_id)` | `kind, source_key, source_url, title, first_seen_at, published_at, verified_at, revision, payload`；唯一 `(kind,source_key)` | 更新来源版本，不重置首次发现时间；缺失不代表下架 |
| `feed_observation(run_id,item_id)` | 外键到批次和条目，组合主键 | 同批重放不重复计数；同条跨日出现不是新增 |
| `feed_user(item_id)` | `saved, read_state, revision, archive_ref` | 只接受用户操作；机器导入不得触碰 |
| `position(position_id)` | `item_id, source_position_key` 组合唯一 | 公告与职位一对多；未拆分公告不猜职位数 |
| `application_ref(application_id)` | `position_id, note_ref, indexed_revision` | 申请进度从已批准的 Markdown 读取；路径未批准只预览，不能宣称已投递 |
| `schedule_rule(rule_id)` / `habit_day(habit_id,date)` | 规则含时区、日期范围、版本、启用状态与例外；实例存规则版本、确认状态、反馈引用 | 规则调整仅影响未来；日期相同不重复排，保留人工变更 |
| `media(media_id)` | `capture_id` 唯一，另存 `object_ref, bytes, mime, state, transcript_state, note_ref` | 备份原件和映射，转写独立重试；不记临时链接 |
| `source_chunk(source_id,revision,block_id)` | `text, observed_at, visibility` | 可重建。按同版本来源引用；文档撤回先停用检索，再清理衍生内容 |
| `memory(memory_id)` / `memory_evidence(memory_id,source_id,revision,block_id)` | `kind, review_state, valid_from, valid_to, observed_at`；每项可核验陈述须有证据 | 保留历史有效期；修正与排除独立存储，重建不能找回已拒绝记录 |
| `exclusion(scope,source_id,block_id)` | `created_at`，整文排除时 `block_id` 为保留标识 `*` | 先排除再检索、索引和外发；不能依赖易变行号，无法确定范围时先排除整文 |
| `suggestion(suggestion_id)` | `reason, evidence_refs, proposed_action, state, revision, operation_id`，非空操作 ID 唯一 | 同一建议只绑定一个接受操作；拒绝不等于执行 |
| `grant_record(grant_id)` / `usage_reservation(job_id)` | 分别保存授权范围、版本、截止、月度上限和本次预留、结算、状态；费用统一整数微美元 | 授权按版本检查，单事务预留，未知费用不释放，不以调用次数充当金额 |
| `core_operation(operation_id)` | `kind, target_id, request_digest, state, result_ref, updated_at` | 仅扩展业务的去重与对账。不能作为判断 Git 是否成功的唯一依据 |

**数据演进**：持久业务表和可重建索引分库或独立命名空间，迁移按版本前进。迁移前保存可独立恢复的副本，恢复至隔离目录后先核对行数、引用、排除清单与媒体可读性。先用关键词、时间、wiki 链接验证 C1；只有在标注样例中无法找回目标且成本允许时才增加语义检索。

## 3. 接口草案

下表是目标契约，不表示这些地址已存在。旧接口迁移时同一业务只保留一个实现。读取只读；写请求必须有 `operationId`，改变旧对象时附基线版本。路由不得接受任意仓库路径、命令或模型工具名。

| 浏览器入口 | 输入 → 输出 | 边界与验收 |
|---|---|---|
| `GET /api/daily` | `date` → 日记快照、版本、任务 | 保留既有日记读入口；不调模型、不触发对账。V02/V09 |
| `POST /api/operations` | `kind, targetDate, targetId, baseRevision, payload` → `operationId, state, revision, result` | 允许的日记、灵感、任务、归档操作；统一 S2。V03–V06 |
| `GET /api/operations/{operationId}` | 操作 ID → 状态与已确认的版本 | 仅核对，不提交。无证据不宣称成功或安全重试。V04 |
| `GET /api/today/extras` | `date` → 已确认规则实例、习惯及候选建议 | 首页独立请求，可降级为空并标记不可用；不触发生成。V09–V10 |
| `POST /api/habits/{habitId}/feedback` | `date, outcome, noteRef, baseRevision` → 当日实例新版本 | 缺失反馈不能转为失败；不修改训练规则。V10 |
| `POST /api/media/uploads`、`POST /api/media/{mediaId}/confirm` | 捕获 ID、类型、长度 → 使用范围有限的上传许可；完成校验 → 持久 `mediaId` | 字节不经过普通业务路由；未确认不写笔记。V11–V12 |
| `GET /api/feed`、`POST /api/feed/{itemId}/state` | 分类、过滤、游标 → 条目与批次；用户变更 → 用户状态新版本 | 收藏与笔记归档分开；来源导入不改人工状态。V13–V14 |
| `POST /api/companion/messages` | `threadId, intent, text, sourceRefs` → 回答、证据、建议 ID | 对话与明确调研分开，普通回答不写 Git。V15–V16 |
| `POST /api/memories/{memoryId}/review` | `decision, baseRevision, correction` → 生效状态 | 更正、排除、遗忘均需展示影响范围；不得静默修改原笔记。V15 |
| `POST /api/suggestions/{suggestionId}/decision` | `decision, baseRevision, targetDate` → 拒绝、稍后、聚焦或一次已确认写入 | 已有任务只聚焦，新任务复用 S2；冲突不重复创建。V16 |
| `POST /api/grants`、`POST /api/grants/{grantId}/pause` | 明确用途、来源、动作、周期、预算、截止 → 授权版本 | 仅由本人确认；模型只能提出草案，不能给自己授权。V16–V17 |

### 写入与恢复示例

```json
{
  "operationId": "38a7ac32-800e-4ac3-b328-9610214c2565",
  "kind": "addNote",
  "targetDate": "2026-01-01",
  "targetId": null,
  "baseRevision": null,
  "payload": {"capturedAt":"2026-01-02T03:58:00+08:00","text":"合成样例：查看草稿"}
}
```

此处无基线只适用于新增，服务端仍读取并核验当前快照。04:02 恢复联网不得改成 1 月 2 日的日记，正文使用捕获时间，重试使用同一个 ID。

1. 收到命令后先验证身份、用途、输入，按稳定操作 ID 和规范化业务内容摘要核对原请求。相同 ID、不同内容返回 `409`。普通 Git 路径的回执依据是提交记录中的操作标识与摘要，不能只查当前 HEAD，也不依赖 N100 内存。
2. 使用 S2 的同一 HEAD 快照与条件提交。已确认重复请求返回原结果引用；若原结果已被后续编辑，不拿旧快照覆盖新页面。并发 HEAD 冲突重算前再次检查同一 ID；未确认是否提交时返回 `pending_verification`，界面只允许核对，不自动重发。
3. 当前提交历史不足以证明状态、异步作业超时、或首次请求丢回执时，保留队列并显示「待核对」。超过可核对窗口的旧离线请求不作为新命令直接执行，交用户决定。会话过期先锁定并重新认证。重放不是放宽权限的理由。
4. 伙伴接受建议时先在后台用版本条件把建议从 `proposed` 改为 `accepting`，绑定唯一操作 ID；再由 Web 走 S2。Git 成功、后台回写失败时，核对原 ID 后补状态，绝不再次建任务。对账只由显式操作或已授权后台作业执行，不由 GET 执行。

## 4. 发布顺序

模拟依赖 → S0–S3 核心保障验证 → 分包接入隔离环境 → S4 全量复核 → 单独批准试用。先开只读扩展，再开经确认的写操作，O1、M1、H1 和付费后台任务分别启用。每项可独立关闭；回退不得清掉唯一副本、历史回执或用户排除规则。
