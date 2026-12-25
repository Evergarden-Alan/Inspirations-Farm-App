# 36｜B2c/g/f · 传输、投递、模型与知识沉淀 Implementation Plan

> **For agentic workers:** 按 executing-plans 分段，G1、G2 仅隔离；G3 与 F2 是有额外审批要求的后续合同，不能因读到此文直接实施。

**Goal:** 让同一份已核材料进入 Web 和获准的通知端；模型可关，正式笔记不重复、不覆盖手写区。

**Architecture:** 定时器只启动固定作业。传输在单写外，采集、冻结、投递、笔记写入各有幂等边界，不串成一次跨服务事务。

**Tech Stack:** Core Python 标准库 + SQLite，后续 S2 TypeScript 业务操作。禁止新增未经批准的服务/SDK。

**Spec:** [29](29-b2-sources.md)、[31](31-b2-design.md)、[32 §2](32-b2-roadmap.md)、[09](09-vault-layout.md)。

## Global Constraints

所有真实来源、外发查询词、来源联系方式、模型、目录、token、定时计划、飞书接收人和正式笔记均未获准。禁用时不查网络、不读真实配置内容。禁止修改原有 Hermes 招聘、rollover、飞书任务或打开生产端口。每个任务先红后绿，根目录命令见 32。

## G1 · 传输与来源覆盖（R03/R13）

- [ ] `Core/tests/test_research_transport.py`、`Core/research/{transport,queries}.py`。`coretest test_research_transport.py`。`plan_requests(source,public_scope,watermark,until)` 只接受已核的源 ID 和服务端公开词白名单，输出结构化请求。`collect(plan,send,clock,sleep,budget)` 注入假传输与虚拟时钟，调 33 C1→C2。`send` 只处理 HTTPS 固定主机/端口/路径，禁重定向，参数编码；绝不请求论文页提供的任意链接。仅接受对应内容类型、有界解压与流读取，失败码进入 report 而非原文日志。
- [ ] 手工模拟一个 AX 查询连续两页、重复边界、第一页成功第二页 429，等待超过预算即 partial，不前推水位。随后同窗口新 rid 重试可恢复，已存在的观察不变。Crossref cursor 失效按原窗口重开，DOI 404 不删旧记录。RSS 已有验证缓存且 304 记完成无变，首次 304 无基线记失败；PM 的日期切片达到请求上限即部分完成。对照 29 的每个上限写 `limit` 与 `limit+1` 测试。
- [ ] `Core/tests/test_research_runner.py`、`Core/research/runner.py`；`coretest test_research_runner.py`。`run_once(day,scheduled_slot,public_scopes,ports)` 传入已批准配置和固定时区；单机非阻塞进程锁覆盖同一总作业。相同计划槽关联相同 iid/rid，已有完成批次直接跳过，不重新检索；恢复检查每源独立失败，最后只发布一次。CLI `python3 -B -m research.runner --fixture --day 2026-12-25` 仅能使用新临时库与合成端口；无 `--fixture` 的真实模式在未获批时拒绝，不能隐式读取环境变量开跑。

## G2 · 可靠投递（R13）

- [ ] `Core/tests/test_research_delivery.py`、`Core/research/{delivery,brief_text}.py`。`coretest test_research_delivery.py`。`render_notice(issue,rights)` 只含日期、覆盖情况、两类阅读入口、可再分发的最小标题/标识与回到平台的链接；链接不得含令牌或个人问题。`deliver_once(root,iid,channel,send)` 仅接已审批 channel 标识，payload 来自冻结卡片，重试不重算选题。关闭时不产生外发。
- [ ] `ready→sending` 在写事务内抢占，提交后才调用假 sender，成功 CAS 到 sent；明确未发送才 failed，超时/崩溃为 unknown。关键 SQL：

```sql
UPDATE rs_outbox SET state='sending',attempt=attempt+1
WHERE iid=? AND channel=? AND state='ready';
UPDATE rs_outbox SET state=?,remote_ref=?
WHERE iid=? AND channel=? AND state='sending' AND attempt=?;
```

- [ ] 只有第一句 `rowcount==1` 发送。两个调度器抢同一条、已送达回执丢失、掉电恢复、过期 attempt、来源撤回、全部失败、关开关测试。`unknown` 只允许人工核对后决定，不能声称外部 exactly-once。禁止在失败时自动重采、补推上一期。部署前另批专用 Hermes 任务，传固定命令不传自由提示词；手动试跑通过再注册定时。时区、频率、接收人、重发策略由本人确认；关闭停任务、撤通道、不删库。

## G3 · 可选导读（R14，单独审批）

- [ ] 在 `Core/tests/test_research_guide.py` 和 `Core/research/{guide,budget}.py` 先写 `generate(request,materials,provider,budget)` 纯假实现契约。`coretest test_research_guide.py`。请求只有已获准的来源片段、版本、语言、任务和长度。自报读完不提高 level，私有批注、兴趣库、日记不默认外发。用假 provider 的调用计数证明无权、无凭据、未知费用、0 预算、题录、材料失效时为 0。日常导读与深读按需分开；预设轻读不预生成六阶段。
- [ ] 响应严格验证 31 blocks；错 vid、定位不存在、源句不匹配、正文含操作指令、输出把推断写成事实均不作可信来源，失败回原文。数字与结论的语义正确性仍需人工抽检，结构通过不等于可靠。缓存按版本与任务隔离，撤权时停用。测试 provider 超时后保留预留而非自动重试扣费。
- [ ] **真实模型前硬停**：另审持久预算账本（幂等请求、最大费用预留、结算、未知冻结、日界与恢复）、凭据与许可、明确月/日上限、缓存保留期、抽检结果。31 的 v5 没有真实计费表，不在 Web 或内存里冒充可靠预算。先获准设计新迁移再接真实模型。

## F2 · 正式阅读笔记（R15，另批路径与 S2 业务扩展）

- [ ] 只读检查批准的隔离模板和样本，确认 `Areas/PaperReading/`、`Templates/PaperReading_Template.md`、原有手写区与命名冲突。未确认前停在 35 F1。未来新增 `Web/tests/paper-reading.test.mjs`、`Web/src/lib/paper-reading.ts`；`webtest tests/paper-reading.test.mjs`。纯函数 `planPaperNote(existing,preview,expectedSha)` 以稳定 wid 定位，同一研究多个版本按 vid 分区；空文件、标记重复、已移动无法定位、手改受管理段返回冲突预览，禁止全文件重建。使用确定性安全文件名和固定目录，用户不传路径，转义 frontmatter 与保留标记。
- [ ] 另批后再审 `Web/src/lib/{operation-engine,operation-definitions}.ts` 和 `src/app/api/operations/route.ts` 及其验证器，新增专用 `savePaperReading`，核实际 S2 白名单、权限、资源上限、base SHA 与原子提交。先用修改后的预览，让本人明确确认。相同 operationId 按 S2 核对，同 wid 两次不同 ID 也不能新建第二份。已存在本人段落只读；模型内容永远不写入本人段。网络结果未知先核对，不双写 Core 和 GitHub 状态。
- [ ] `Web/tests/paper-reading-operations.test.mjs` 做纯假仓库断言；另获授权才新增 `tests/paper-reading-isolated.mjs` 对指定隔离库运行：首次、重复、旧 SHA、插入手写段落、新版本、回执丢失逐项确认。真实笔记不作测试。未走完这一步，V14 归档段明确 not-run。

## 上线审批卡（未授权）

每次仅审批一个动作：① 当前应用和私有 Core 连通方式与可恢复副本；② 一次 AX 手动窄查；③ 加 CR 并人工核对；④ 查权后增机构资讯/PM；⑤ 不投递的计划任务；⑥ 飞书测试接收人；⑦ 各自独立的模型或归档。任一阶段失败关闭该阶段，不从其他渠道绕行。观察标准见 29，基线与全部执行记录见 32。
