# 33｜B2a–d · 身份、读法、采集与选题 Implementation Plan

> **For agentic workers:** 按 executing-plans 逐项实施；只执行批准的任务，不自行委派。

**Goal:** 在隔离环境从假源生成有证据、可重放的分层简报。

**Architecture:** 第一批无 I/O，第二批才接 SQLite 副本与假源。网络、模型和调度不进入写事务。

**Tech Stack:** Python 3.11+ 标准库、sqlite3、unittest。

**Spec:** [31](31-b2-design.md) §2–3、[29](29-b2-sources.md)、[30](30-b2-experience.md)。

## Global Constraints

[32 §2](32-b2-roadmap.md) 全部适用。下列路径相对 Core。每个 `test_research_*.py` 放在 `tests/`，新模块放 `research/`，除指定迁移任务外不动 farm_core。文中样例为最小可执行合同，不是应用实现。**首批止于 D1**。

## A1 · 身份与关系（R01 纯函数）

- [ ] 新建 `tests/test_research_identity.py`，先运行 `coretest test_research_identity.py` 红灯；再新增 `research/__init__.py`、`research/identity.py` 与 `research/types.py`。最小测试：

```python
import unittest
from research.identity import doi_key, arxiv_key
class Identity(unittest.TestCase):
    def test_exact(self):
        self.assertEqual(doi_key(' https://doi.org/10.1234/Ab.C '),'10.1234/ab.c')
        self.assertEqual(arxiv_key('2612.00001v12'), ('2612.00001',12))
        self.assertEqual(arxiv_key('astro-ph/9901001v2'), ('astro-ph/9901001',2))
        with self.assertRaises(ValueError): doi_key('bad')
        with self.assertRaises(ValueError): arxiv_key('2612.00001v0')
```

- [ ] 完整匹配，不把 `v` 作为任意截断点。`arxiv_key` 缺版本返回 `(base,None)`，不可默认为 v1；冲突不可覆盖。建立不可变 `Candidate(source,keys,edition,payload,relations)`；keys 是可信本版命名空间键，`relations` 提及的 DOI 不是本版别名。`resolve(candidate,key_to_work,verified_edges)` 返回 `new|attach|review|reject` 与已有 wid 或空，ID 创建留给仓储。新闻使用自己的键。
- [ ] 新增测试：伪 resolver、后缀括号、同标题不同 DOI、预印本提及未核 DOI、已核一端、双强键冲突、新闻引用及相反方向；重跑前述命令，验证无网络依赖。

## B1 · 读法与配置（R04）

- [ ] 新建 `tests/test_research_policy.py`、`research/policy.py`。`coretest test_research_policy.py`。先测不存在模块，再按 31 的范围实现 `validate_preferences(config)`、`choose_mode(kind,override,direct)`，其中 `direct` 只含已命中的关注项。`winner` 返回 ID 供解释；恢复默认与未设置都传 None。

```python
def choose_mode(kind, override, direct):
    if kind == 'news': return ('news', None)
    if override is not None: return (override, None)
    ranked = sorted((p for p in direct if not p['paused']),
                    key=lambda p: (-p['priority'],p['mode']!='deep',p['id']))
    if not ranked: return ('light', None)
    return (ranked[0]['mode'],ranked[0]['id'])
```

- [ ] 对经过验证的元组运行：同级 light+deep 次序互换均 deep，高优先级 light 覆盖低优先级 deep，暂停/无命中 light，人工覆盖始终优先；资讯强制 news。零、重复 ID、Unicode 等价标签、总和 99、负值、bool、空兴趣列表逐项断言。无硬编码学科或真实用户默认值。

## D1 · 去重、三路混排与证据（R02/R05）

- [ ] 新建 `tests/test_research_rank.py`、`research/rank.py`、`research/evidence.py`。`coretest test_research_rank.py`。先构造纯数据：同一 wid 在两队、单个拓展、相反结果、撤稿、题录、未知来源；打乱输入顺序必须同结果。`eligible`、`match`、`sort_key`、`blend`、`validate_blocks` 分开测试。
- [ ] 已排序的 3 个队列形如 `[[wid,...],...]`，实现以下小内核，先校验配比与 limit；再将 `(wid,index)` 还原到冻结版本，保留全部依据和选中原因。多条版本先按可信状态、正式版、版本序、修订号、稳定 ID 确定，不能按 `v9 > v10` 字符串选。

```python
def blend(queues, mix, limit):
    pending = [list(q) for q in queues]
    chosen, counts, result = set(), [0,0,0], []
    while len(result)<limit:
        for q in pending:
            while q and q[0] in chosen: q.pop(0)
        valid = [i for i,q in enumerate(pending) if q and mix[i]]
        if not valid: break
        i = max(valid,key=lambda k:(mix[k]*(len(result)+1)-100*counts[k],-k))
        wid = pending[i].pop(0)
        chosen.add(wid); counts[i]+=1; result.append((wid,i))
    return result
```

- [ ] `blend([['a','b'],['a'],['c']],[50,0,50],3)` 应得 `[('a',0),('c',2),('b',0)]`。`[100,0,0]` 且 direct 空返回空。桥接没有可追溯依据不能入队，摘要无标注不能凭空补方法。`coretest 'test_research_*.py'` 与 Core 全量，交接并停。

## A2 · 追加表，仍不切运行态

- [ ] 先核 32 第二批准入。当 `VERSION!=4`、已有未合并迁移或审批不足则停。新建 `tests/test_research_schema.py`，`coretest test_research_schema.py`。在 `:memory:` 开 FK，逐条执行 `SCHEMAS[4]` 并种 `application_id/user_version`。新增 `farm_core/research_schema.py` 的 `V5` 元组，逐条对应 31 SQL；不读 docs 当运行时资源。
- [ ] `apply_v5(db)` 要求已有事务且版本 4；循环 `db.execute(statement)`，禁止 `executescript` 隐式提交；设 user_version=5 并核 FK。`farm_core/store.py` 先仅注册 `SCHEMAS[5]=SCHEMAS[4]+V5`，`verify_version(db,5)` 核结构。断言重复键、错配 `(wid,vid)`、阶段 7、无声明完成、失败水位、重复 card 排名与外键均拒绝，回滚后仍为 v4。

## A3 · 完整性、隔离升级与恢复（R12）

- [ ] 新增 `tests/test_research_upgrade.py`。`coretest test_research_upgrade.py`。先用真实 `SCHEMAS[4]` 合成有日程、岗位、意图与命令回执的 v4；从 `tests/test_feed_upgrade.py` 复用思路而非假造空 v5。`farm_core/feed_schema.py::inventory` 放行 5、v4 两表条件改为 `version>=4`，仅 v5 合并如下白名单；`farm_core/snapshot.py::_check` 在版本≥2 直接 `inventory(db,version)`，否则 v5 将误按 v3 核对。

```python
RS_ORDER = {'rs_work':'wid','rs_key':'ns,value','rs_run':'rid','rs_version':'vid',
 'rs_seen':'rid,vid','rs_relation':'src,dst,kind','rs_object':'oid','rs_pref':'rev',
 'rs_issue':'iid','rs_card':'iid,wid','rs_library':'wid','rs_read':'vid',
 'rs_link':'vid,oid','rs_receipt':'seq','rs_outbox':'iid,channel'}
```

- [ ] `farm_core/migrations.py` 新建 `upgrade_research(source,backup_dir,target)` 复用 `upgrade_copy(...,old=4,new=5,migrate=_upgrade_research_copy)`。预检三个目录独立、父目录私有、目标与备份不存在，不传源目录给清理逻辑。回调核 `before=inventory(db,4)`，apply 后 `inventory(db,4)==before` 且 `inventory(db,5)` 新表全空；错则回滚。源/备份/目标完整性与外键都要过。测试在中途注入异常不发布、重复目标拒绝、备份保留。
- [ ] 在同一变更内切 `store.VERSION=5` 并在 `initialize` 的 apply_v4 后加 apply_v5（只改常量新库会失败）。核 `tests/test_store.py` 当前库 `_check(db,4)` 用 VERSION，`tests/test_feed_upgrade.py` 明确历史终点 `connect(v4,version=4)`，核 `tests/test_health.py` 版本，不能放松历史版本断言。`coretest 'test*.py'`。给 rs 表写含批注和回执的合成集，backup→restore，逐表主键排序比较 count+内容；改等长文本必须报差异，核旧岗位和日程仍读写。无恢复证据不进入写服务。

## C1 · 合成适配器（R03，无 I/O 可提前）

- [ ] 创建 `tests/fixtures/research/{arxiv.xml,crossref.json,mit.xml,pubmed.json}` 手写合法最小信封，含命名空间、跨页重复、日期缺失、坏行、独立更正、新闻关联；故障由测试改字节。`tests/test_research_sources.py` → `coretest test_research_sources.py`。`research/sources/{__init__,atom,crossref,rss,pubmed}.py` 各导出 `parse(data:bytes)` 返回 `(candidates,issues,next_hint)`。先 AX/CR，后 RSS/PM，未核权不启用。
- [ ] 对照 29。仅受限 UTF-8 XML；在解析前拒绝 DTD/实体声明、超限、非预期根与编码，限制深度/元素数；仅取文本，不渲染原 HTML。JSON 拒绝异常常量与重复键。假 ESearch 的 IDs 与 ESummary 返回逐一核对。正常空、HTTP 200 错误体、未知结构、仅坏行、正文冒充来源指令分别断言。解析函数不发 HTTP，不持久化原始响应。

## C2 · 每源批次与观察（R01/R03）

- [ ] `tests/test_research_ingest.py` 先红，新增 `research/{batch,repository}.py`，`coretest test_research_ingest.py`。`prepare_run(source,scope,pages,window,rid,clock)` 产规范化批次，摘要不含重试时间；`ingest(root,batch)` 用 `farm_core.unit_of_work.write`。先核 rid，再核 scope 水位；同 ID 同摘要回原统计，不同拒绝。先插 run 再写版本、seen 和关系。迟到旧版本只补历史，不覆盖新版；更正/撤稿新增修订并给旧项叠警示。
- [ ] 重放两次；不同 run 同内容只新增观察；强键跨 work、报道指向论文、部分失败与正常空分开；注入写中断检查逐表回滚。补读状态后重采验证用户表与回执逐字节不变。`coretest 'test_research_*.py'`。

## D2 · 冻结发布（R02/R05/R10）

- [ ] `tests/test_research_issue.py`、`research/issue.py`。`coretest test_research_issue.py`。`build_issue(snapshot,now,iid)` 用 D1 纯选材，锁外计算。`publish(root,issue,delivery_enabled=False)` 事务核已有 iid、快照、day/seq，写 rs_issue/card；仅获批才写 outbox。无模型时事实只来自可显示来源文本，解释用可追溯规则或留空。
- [ ] 上海 23:59→00:00、部分可用、全部失败留旧、成功零、相同 iid 重放、同日不同 iid 未经批准拒绝、发布前改偏好触发重新计算、已发同版本不重复。全量 Core 绿，记录各源尚未实测；停止，不自行开放服务。
