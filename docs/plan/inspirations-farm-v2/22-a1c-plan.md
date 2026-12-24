# 22｜A1c 规则、例外与时间轴 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline after explicit approval. Steps use checkbox (`- [ ]`) syntax. Review each gate separately.

**Goal:** 配置一组明确的周期安排并单日调整；让手机和电脑看到相同的固定安排，同时不向日记添加任何隐式任务。
**Architecture:** 用 Core 的版本化规则与例外按需展开，GET 不写。Next 同源转发特定业务命令，Web 主卡只从有效快照选择下一步。
**Tech Stack:** Python 3.11+ 标准库、0a SQLite、0b 接入契约、当前 Next.js / TS / React、Node test、Playwright。
**Spec:** [21](21-a1c-design.md) 为本包行为准则；另读 [12](12-a1-today-design.md)、[13](13-a1-visual-review.md)、[19](19-core0b-design.md)、[20](20-core0b-plan.md)。规划不是实施授权。

**示例验证边界（2026-12-24）**：仅在临时目录提取文档片段，结合 15 和 20 的示例验证了 T1 三个用例、T5 选择器，另在临时 v1 库事务内逐条执行 T2 DDL 并模拟 T3 的首次应用、同 ID 重复、异内容、旧版本与回滚。正式 v1→v2 迁移、完整命令校验、七日预览、Web 时间轴、服务身份与 K5 恢复均未执行。不能把这些数据写成正式产品验收结果。

## Global Constraints

- 首先核对 `git status -sb -uall`、`git log -1 --oneline`、应用 `AGENTS.md` / `CLAUDE.md`、本地 Next 路由指南和 A1a/b、0a、0b 验收记录。`personal-core/` 简称 Core，`inspirations-farm-app/` 简称 Web。A1a/b 移动端收尾尤其是跨日 M03、N1/N2 复核，0a 备份，0b K1–K4 必须完成后再接受控服务。缺前置时只允许经授权做纯函数与临时样例，不能自行授权数据迁移。
- 按 T1→T6 推进，逐步记录红灯、最小实现、绿灯、回退方法。每个阶段只动列出的文件及相应 fixture。只用合成数据和新建的临时库，禁止生产写入、联网、模型、通知、外部 Cron、真实个人日程、测试远端清理和自动提交。网页无服务时必须仍可工作。
- 以下 v2 假设正式实施时只有 0a v1。若迁移号被其他包占用，先停止并重排迁移版本。B1b 不能复用同一版本。下文代码片段验证关键契约，不代替全部实现、数据库升级评审或服务开通授权。

```sh
coretest() { (cd personal-core && python3 -B -m unittest discover -s tests -p "$1" -v); }
webtest() { (cd inspirations-farm-app && node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs --test "$@"); }
```

## T1｜实例展开与时区（无 IO）

**Files:** Core `farm_core/schedule.py`、`tests/test_schedule.py`。输入 `versions` 是已校验的完整规则版本列表（21 示例的 rule 加内部 `ruleVersion`），`exceptions` 是元组键至 `{action,slot?}` 映射。输出满足 19 的有序实例，未加包装。`restore` 在当前投影中移除对应键。所有查询、预览与确认复用一个展开器。

- [ ] 先新建以下测试，`coretest test_schedule.py` 应因缺实现失败。加入 21 实例表全量行，以及例外不污染下一周期、同名不同 ID、后续版本、有效期闭区间、未启用与闰日。

```python
# personal-core/tests/test_schedule.py
import unittest
from farm_core.schedule import expand

RULE=dict(ruleId='r',ruleVersion=1,name='合成',enabled=True,timezone='Asia/Shanghai',
          effectiveFrom='2026-12-01',effectiveUntil=None,weekdays=[3,4,5],slots=[])

def slot(key, start, end=None, offset=0):
    return dict(slotId=key,title='合成节点',start=start,end=end,endDayOffset=offset)

class Schedule(unittest.TestCase):
    def test_edges_and_cancel(self):
        rule=dict(RULE, slots=[slot('point','04:00'),slot('early','01:00'),slot('left','02:00','04:00')])
        rows=expand('2026-12-24',[rule],{})
        self.assertEqual([(r['localStartDate'],r['slotId']) for r in rows],
                         [('2026-12-24','point'),('2026-12-25','early'),('2026-12-25','left')])
        off={('r','2026-12-24','point'):{'action':'cancel'}}
        self.assertEqual(len(expand('2026-12-24',[rule],off)),2)
        self.assertTrue(any(r['slotId']=='point' for r in expand('2026-12-31',[rule],off)))

    def test_overlap_keeps_original_identity(self):
        rule=dict(RULE,weekdays=[3],slots=[slot('late','23:50','04:10',1)])
        a=expand('2026-12-23',[rule],{})
        b=expand('2026-12-24',[rule],{})
        self.assertEqual(len(a),1); self.assertEqual(a,b)
        self.assertEqual(a[0]['localStartDate'],'2026-12-23')
        ex={('r','2026-12-23','late'):{'action':'override','slot':slot('late','23:00','04:00',1)}}
        self.assertEqual(expand('2026-12-24',[rule],ex),[])

    def test_version_and_end(self):
        a=dict(RULE,slots=[slot('m','10:00')],effectiveUntil='2026-12-24')
        b=dict(a,effectiveFrom='2026-12-25',effectiveUntil=None,ruleVersion=2,enabled=False)
        self.assertEqual(len(expand('2026-12-24',[b,a],{})),1)
        self.assertEqual(expand('2026-12-25',[a,b],{}),[])
```

- [ ] 新建纯函数。先选择最新版本，**再**判停用、星期和截止，不能令旧版本复活。所有输入先经 T3 规则校验；下面只处理已校验的业务对象。若超量或来源损坏，不能截断或输出完整空集。

```python
# personal-core/farm_core/schedule.py
from datetime import datetime, timedelta
from .today import TZ, day_of, validate

def expand(target, versions, exceptions):
    day=day_of(target)
    lo=datetime(day.year,day.month,day.day,4,tzinfo=TZ)
    hi=lo+timedelta(days=1)
    out=[]
    for shift in (-1,0,1):
        local=day+timedelta(days=shift)
        ds=local.isoformat()
        active={}
        for r in versions:
            if r['effectiveFrom']>ds:
                continue
            old=active.get(r['ruleId'])
            if old is None or (r['effectiveFrom'],r['ruleVersion'])>(old['effectiveFrom'],old['ruleVersion']):
                active[r['ruleId']]=r
        for rid,r in active.items():
            if not r['enabled'] or local.isoweekday() not in r['weekdays']:
                continue
            if r['effectiveUntil'] is not None and ds>r['effectiveUntil']:
                continue
            for raw in r['slots']:
                key=rid,ds,raw['slotId']
                ex=exceptions.get(key)
                if ex and ex['action']=='cancel':
                    continue
                if ex and (ex['action']!='override' or ex['slot']['slotId']!=raw['slotId']):
                    raise ValueError('invalid_exception')
                slot=ex['slot'] if ex else raw
                start=datetime.fromisoformat(ds+'T'+slot['start']+':00+08:00')
                end=None
                if slot['end'] is not None:
                    end=datetime.fromisoformat(ds+'T'+slot['end']+':00+08:00')+timedelta(days=slot['endDayOffset'])
                if not (lo<=start<hi if end is None else start<hi and end>lo):
                    continue
                out.append(dict(ruleId=rid,slotId=raw['slotId'],localStartDate=ds,title=slot['title'],
                                startsAt=start.isoformat(),endsAt=end.isoformat() if end else None))
    return validate(target,dict(date=target,revision='preview',coverage='complete',slots=out))['slots']
```

- [ ] 复跑，确认输入未改、空结果明示、排序稳定、跨午夜只引用唯一键。不得把两天相交结果相加作为事件数量。预览 7 个日历日以实际起点过滤窗口并按实例键去重；不能简单拼接 7 份逻辑日输出（会漏第一天凌晨）。

## T2｜版本化迁移与恢复门（单独评审）

**Files:** Core `farm_core/{store.py,snapshot.py,health.py,migrations.py}`、`tests/{test_store,test_snapshot,test_health,test_schedule_migration}.py`。只做临时库 v1→v2；不要给 `initialize`、服务启动或 `/ready` 加隐式迁移。

- [ ] 先保留原 v1 SQL 检查与拒绝外库行为；把内部校验拆为显式支持版本的 `verify_version(db, version)`。`connect` 默认只接受当前运行版本；维护入口允许**只读**识别 v1 并备份。已有“过新版本”用 `VERSION+1` 测试，固定 v1 的历史 fixture 仍需覆盖。`readiness` 按实际支持版本查验。
- [ ] 用临时 v1 库插入哨兵行。`upgrade(source, backup_dir, target)`：校验 v1，先备份到独立私有目录，复核后恢复到另一个全新目录，在该副本中进行升级。源库和备份原封不动。`BEGIN IMMEDIATE` 内逐条执行固定 DDL，写 `PRAGMA user_version=2`，核表、外键、哨兵和完整性后提交；禁止在此事务内用 `executescript`。失败回滚、不发布，不能自动改生产指针。

```sql
CREATE TABLE schedule_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), rev INTEGER NOT NULL CHECK(rev>=0));
INSERT INTO schedule_state VALUES(1,0);
CREATE TABLE schedule_rule (rule_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), effective_from TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(rule_id,version));
CREATE INDEX rule_effective ON schedule_rule(rule_id,effective_from,version);
CREATE TABLE schedule_exception (rule_id TEXT NOT NULL, local_day TEXT NOT NULL, slot_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('cancel','override')), payload TEXT, origin_version INTEGER NOT NULL, PRIMARY KEY(rule_id,local_day,slot_id), FOREIGN KEY(rule_id,origin_version) REFERENCES schedule_rule(rule_id,version), CHECK((action='cancel' AND payload IS NULL) OR (action='override' AND payload IS NOT NULL)));
CREATE TABLE schedule_receipt (operation_id TEXT PRIMARY KEY NOT NULL, request_digest TEXT NOT NULL, applied_rev INTEGER NOT NULL UNIQUE, rule_id TEXT NOT NULL, action TEXT NOT NULL, applied_at_utc TEXT NOT NULL);
```

- [ ] `body` 只存完整已校验的规则 JSON，版本从表读取；`ruleId/effectiveFrom` 与列不一致时拒绝读。例外以实际起始日期为键；`origin_version` 保留创建依据，不因未来规则修订丢掉原来源。`restore` 删除指定例外当前状态，历史回执保留。新增、修改、停用规则均插入新版本。`schedule_receipt` 是扩展域回执，不接管 S2 或 F4。
- [ ] `coretest 'test_schedule_migration.py'`：v1 原文件摘要不变、目标含哨兵且 v2、重复目标拒绝、备份不可用零升级、第三条 DDL 故意失败后无部分表、版本未知或空间不足停止。新库 v2 的 `backup/restore` 必须核对四表内容与外键，不只 `core_meta`。已有迁移或版本占用即停，不临时改版本绕过。恢复测试通过前不得在生产切换。

## T3｜规则命令、预览与幂等

**Files:** Core `farm_core/{schedule_commands,schedule_reader,schedule_tx}.py`、`tests/{test_schedule_commands,test_schedule_reader}.py`。`preview(root, command, now)` 只读；`apply(root, command, now)` 返回 `{operationId,state,revision,ruleId}`；`read_day(root,target)` 通过一个读事务取得一致版本与实例。`now` 必须是服务端有时区的时刻，测试可注入。先按 21 两个 JSON 例子加测试。

- [ ] 预览与写入共用白名单校验器：真实日期、适用日、非空名称与标题、节点数、稳定且唯一的 ID、合法本地时刻和 offset、有效期；禁止陌生字段及布尔冒充整数。`override` 用同原始 `slotId` 的完整节点替换，禁止改起始日。按原规则确认目标存在，取消已取消、恢复无例外、已过时段、未来版本冲突返回明确冲突；不默默增加版本。`disable` 保存完整 `enabled=false` 的新版本。未确认不落库。
- [ ] 先写 `coretest test_schedule_commands.py`：新建两次同 ID 同内容统计只增 1；同 ID 不同内容冲突；两条不同命令同一旧版本只有一条生效。模拟在业务 SQL 后、写回执前抛错，业务表、集合版本及回执必须同时回滚。测试新建→单日取消→再次查询→次周保持→恢复→调时→停用、空库首次 `s0`、以前日期不变、未来例外确认、重复接受和迟到回执。测试时钟放在事件之前。
- [ ] 规范化仅对已校验输入做固定 JSON 排序和编码；保留节点次序，排序星期。摘要按规范化命令（含原 baseRevision 和动作，不含传输时间）计算。授权检查先于回执查询；重试先核对原摘要，再看当前版本与时钟，避免已提交命令跨版本、跨时段后变成冲突。下面提供同一短事务的最小边界，业务 SQL 通过内部 `mutate(db)` 注入；回调不得接触网络或自行提交。

```python
# personal-core/farm_core/schedule_tx.py
from .unit_of_work import write

class Conflict(Exception):
    pass

def commit_once(root, command, digest, stamp, mutate):
    op=command['operationId']
    with write(root) as db:
        row=db.execute('SELECT request_digest,applied_rev,rule_id FROM schedule_receipt WHERE operation_id=?',(op,)).fetchone()
        if row:
            if row[0]!=digest:
                raise Conflict('OPERATION_ID_CONFLICT')
            return dict(operationId=op,state='duplicate',revision=f's{row[1]}',ruleId=row[2])
        current=db.execute('SELECT rev FROM schedule_state WHERE singleton=1').fetchone()[0]
        if command['baseRevision']!=f's{current}':
            raise Conflict('STALE_REVISION')
        rid=mutate(db)
        changed=db.execute('UPDATE schedule_state SET rev=rev+1 WHERE singleton=1 AND rev=?',(current,))
        if changed.rowcount!=1:
            raise Conflict('STALE_REVISION')
        db.execute('INSERT INTO schedule_receipt VALUES(?,?,?,?,?,?)',
                   (op,digest,current+1,rid,command['action'],stamp))
        return dict(operationId=op,state='committed',revision=f's{current+1}',ruleId=rid)
```

- [ ] `coretest test_schedule_reader.py`：读事务内先取 `rev`、再取相关版本和例外，读取前后 `total_changes` 不增加；损坏行不得被吞为完整空集。预览读取同一版本并返回受影响例外和冲突，查到旧版本必须重新预览。`read_day` 只返回 19 定义的活动字段。管理视图按受控键查取消和原始信息，禁止任意 SQL、路径或脚本。

## T4｜受控接口（写入与只读分开批准）

**Files:** Core 新增 `service/schedule_app.py` 及 `tests/test_schedule_service.py`，保留原 `service/today_app.py`；Web 新增 `src/lib/schedule-client.ts`，`src/app/api/schedule-rules/route.ts`、`preview/route.ts`、`[ruleId]/exceptions/route.ts`（后两项相对 `schedule-rules/`）、`src/app/api/schedule-operations/[operationId]/route.ts` 和 `tests/schedule-routes.test.mjs`。不修改原 Git 写入引擎。

- [ ] 先验证只读：`make_app` 注入 `read_day`，空 v2 与没有授权来源要不同。只开 `today.read` 时可看时间轴，管理和变更均拒绝。再审批管理命令。`schedule.read` 仅管理视图、只读预览及核对；`schedule.write` 仅确认后的变更。新服务请求范围不得来自客户端。Web 路由先 `guardApi`，POST 带 `mutation:true`，限制请求体 32 KiB，固定路径解析、严格输入、同源和私有不缓存。返回稳定业务码，不转发上游异常。
- [ ] 测 `400` 缺确认、`401/403`、`409`（ID、版本、目标冲突）、`413`、停服务、慢响应和返回丢失。写响应未知按原 ID 核对，不能做第二次 POST；已确认但回读失败文案分开。读请求的超时/取消沿用 K4；写方中断不能推断回滚。所有规则变化断言 `/api/operations`、Git、Hermes 与通知调用均为零。`coretest test_schedule_service.py` 和 `webtest tests/schedule-routes.test.mjs` 分别红绿。

## T5｜时间轴、行动选择与编辑

**Files:** Web `src/features/daily/{fixed-agenda.tsx,use-today-extras.ts,schedule-editor.tsx,agenda-action.ts,daily-dashboard.tsx,next-action-card.tsx}`、`tests/agenda-action.test.mjs`、`tests/e2e/a1c-agenda.spec.ts`。不重复引入另一个 `DaySnapshot` 或专注计时器。

- [ ] `useTodayExtras(enabled,viewDate)` 在 Dashboard 所有条件返回之前调用，独立于日记快照。`apiFetch` 传 `retryOnNetworkError:false`、每轮新 signal、2500 ms 展示超时；变更日期、禁用、卸载时撤销，配合 `createRequestGate()` 忽略不理取消的旧响应。开关关闭、旧日期回包、Strict Mode 重挂载、断网、慢返回均需覆盖。主题和倒计时不得触发重新取数。
- [ ] `NextActionState` 保留原五种，新增 `appointment`、`overlap`、`pastView`，原 F1 未决提示和旧日专注恢复保留；`agenda-action.ts` 注入当前毫秒而非依赖设备格式。下列是固定安排候选函数，外层必须先判 `currentLogicalDate === viewDate`、专注、快照和规则可信度。`end` 为毫秒或 null，时间点在本分钟内高亮，区间结束立即消失。

```ts
// inspirations-farm-app/src/features/daily/agenda-action.ts
export interface SlotTime { key:string; start:number; end:number|null }
export function selectAgenda(now:number, slots:readonly SlotTime[]) {
  const current=slots.filter(s=>s.start<=now && now<(s.end??s.start+60_000));
  if(current.length) return {kind:current.length>1?'overlap':'current',items:current} as const;
  const upcoming=slots.filter(s=>s.start>now && s.start-now<=30*60_000);
  if(!upcoming.length) return null;
  const first=Math.min(...upcoming.map(s=>s.start));
  return {kind:'upcoming',items:upcoming.filter(s=>s.start===first),minutes:Math.ceil((first-now)/60_000)} as const;
}
```

```js
// inspirations-farm-app/tests/agenda-action.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {selectAgenda} from '../src/features/daily/agenda-action.ts';
test('半小时提醒、单点、区间及重叠不改变输入',()=>{
  const t=Date.parse('2026-12-24T08:00:00+08:00'), m=60_000;
  const a={key:'a',start:t,end:null},b={key:'b',start:t+30*m,end:t+210*m};
  assert.equal(selectAgenda(t-31*m,[a,b]),null);
  assert.equal(selectAgenda(t-30*m,[a,b]).minutes,30);
  assert.equal(selectAgenda(t-24*m,[a,b]).minutes,24);
  assert.equal(selectAgenda(t,[a,b]).kind,'current');
  assert.equal(selectAgenda(t+m,[a,b]).minutes,29);
  assert.equal(selectAgenda(t+30*m,[a,b]).kind,'current');
  assert.equal(selectAgenda(t+210*m,[a,b]),null);
  assert.equal(selectAgenda(t,[a,{...a,key:'c'}]).kind,'overlap');
});
```

- [ ] `webtest tests/agenda-action.test.mjs` 先测后实施。只让一个主行动可见，固定安排与任务树分开，不复用勾选框。宽屏沿用 D 双栏，窄屏有后续时先时间轴，完整确认无后续时任务优先，操作期间不换位。`disabled` 时仍满足旧 0 请求；不得删除或改弱 A1a 断言。主卡没有候选或服务失败不推断“今天全天空闲”。
- [ ] 编辑器复用已修正的移动弹层方式。新建→校验→7 日预览→本人确认；区分改当次/改以后；可查看并恢复单日取消；空星期无法确认。待核对锁提升到工作区且路由返回后可见，键以 `schedule:` 隔离；状态查询用 `/api/schedule-operations/`，不能误调 Git 回执。保持 `type` 联合约束，不能将 Core 命令伪装成 `OperationKind`。新版本冲突保留草稿、重做预览。

## T6｜K5 联合验收与回退

- [ ] 使用合成日程验证 V09.2/.3：07:29、07:30、07:36、08:30、11:30、14:00，04:00 边界、跨日、单日取消与下周复原、修改未来版本、重叠、时区不同时主题独立。V09.6 用隔离日记模拟 07:30 重复运行，确认有任务不覆盖、空日程只补一次、原 ID/杂记不变、周期项从未写入日记。R5 未复验不能据此前端结果宣布真实 H1 通过。
- [ ] 补 V09.1/.4/.5/.7/.8/.9 全回归和 M01–M04；合成服务重启、停止、超时、迟到、错日及部分空集。备份→恢复至新目录→读相同规则/例外/回执→复放原 ID 不再写；恢复后保持通知、模型和写开关关闭。A1c 的测试模式绝不强制应用真实联网。
- [ ] 跑 `coretest 'test*.py'`、[11 §5](11-product-roadmap.md) 全部门槛，获批才跑隔离 E2E。另记录服务和时间轴关闭后日记、专注、捕获仍正常。保存日期化报告，逐项标注 passed/failed/not-run。失败先关闭规则写、再关闭 extras，不删库。升级后已有新命令时禁止直接回切旧库：停写、核对回执、保存新库、确认人工恢复策略，避免丢取消记录或重发。禁止自动进入 B1b 或上线。
