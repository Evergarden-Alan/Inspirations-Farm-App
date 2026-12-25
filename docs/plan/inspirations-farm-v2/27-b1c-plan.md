# 27｜B1c 探索与科研机会 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task after explicit approval. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按已确认的 C + C 方案，默认展示个性化简报，可独立表达跟进意图、验证来源、手动跟进独立职位并预览一份可带去 Obsidian 的申请记录，且不破坏日常工作台。

**Architecture:** 在实际 B1b v3 上先完成只读投影与 Web 交互。待迁移与写权限单独通过，增加 v4 业务回执、独立意图表和受控个人命令，沿用 Core 单写事务。Web 只展示、管理交互和生成本地预览；不做第二个采集器或申请状态库。

**Tech Stack:** Python 3.11+ 标准库 / SQLite / WSGI 隔离回环，现有 Next App Router、TypeScript、Node test、Playwright；不加依赖。

**Spec:** [25 需求与体验](25-b1c-experience.md)、[26 正式设计与契约](26-b1c-design.md)、[23 批次](23-b1b-data-design.md)、[09 申请笔记](09-vault-layout.md)、[04 V13](04-acceptance.md)。2026-12-25 `165fccb`；仅授权设计，不代表批准实现、修改导航、迁移或发布。

## Global Constraints

- `Core` = `personal-core/`，`Web` = `inspirations-farm-app/`。只改每步列明的相对路径及对应测试。先写失败用例、记录预期失败、再最小实现、重跑、核对 diff；不自动提交、推送、部署或删测试产物。重叠工作区先协调。浏览器优先华为鸿蒙及桌面，真机结果单列。
- 只用合成数据、临时私有目录和获批的本机回环；不连接服务器、GitHub、飞书、Hermes、实际模型或 vault，不读真实台账。原型及演练数据不得复制到正式运行时；不得把新动作加入 `/api/operations`、通用文件路径、SW 或离线队列。
- 阶段批准：**R0–R3 只读**，用户确认导航后才接入 Shell；**W0–W3 写入**须另批候选 v4 与隔离命令；**E 联验**。任意门禁未通过时，仅交到最近绿灯。文档中的可运行片段覆盖关键合同，不能取代未运行的接口、迁移、回归和真机测试。不要将任务框按演练结果预先勾选。

## R0｜预检与测试函数

**Files:** 只读 [0b](2026-12-25-core0b-verification.md)、[A1c/B1b](2026-12-25-a1c-b1b-verification.md)、`Web/AGENTS.md`、`Web/node_modules/next/dist/docs/app/api-reference/file-conventions/{route,dynamic-routes}.md` 及 `Web/node_modules/next/dist/docs/app/api-reference/functions/use-router.md`。核对真实 `farm_core/{store,migrations,feed_schema,snapshot}.py` 和 `feed/repository.py`。

```sh
git status -sb -uall
git log -6 --oneline
coretest() { (cd personal-core && python3 -B -m unittest discover -s tests -p "$1" -v); }
webtest() { (cd inspirations-farm-app && node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs --test --test-isolation=none "$@"); }
coretest 'test*.py'
webtest tests/workspace-navigation.test.mjs tests/core-client.test.mjs tests/schedule-routes.test.mjs
```

- [ ] 记录实际分支、版本、并行工作区和基线；报告中的 Core 69 项、Web 284 项仅供核对，不代替复跑。确认 `VERSION=3`、v3 DDL 名称与主键，调度/规则读写不依赖 feed。读环境先检查 SQLite 支持窗口函数。没有批准或 v3 未落地则停。
- [ ] 首屏与个人意图已确认 C + C，见 25 §4；核对阅读三态建议、四入口、纯预览、职位确认不可直接删除、v4 写入边界。A1c T6 标记部分通过，不能在交接时写成全链验收通过。避免变更当前 A1c 实现补其他功能。

## R1｜读投影、统计与分页（v3 不增表）

**Files:** 新建 Core `feed/{projection,paging,reader}.py`、`tests/{test_feed_paging,test_feed_reader}.py`，复用 `tests/test_job_batch.py::batch`、`tests/test_job_digest.py::report`。导出 `page(root, filters, now, cursor=None)` 和 `detail(root, item_id, now, snapshot=None)`；`now` 由服务端注入有时区时刻。返回 [26 §2](26-b1c-design.md) 的 Page / Detail。

- [ ] 先建测试，执行 `coretest test_feed_paging.py` 预期缺模块。创建 `test_feed_reader.py`，`initialize(root)` 后空库返回 `latest=null`，不能补模拟数据。使用 `ingest(root,*batch(1))` → `ingest(root,*batch(2,[dict(ROW,deadline='2027-01-01')],report()))` → `ingest(root,*batch(3,ok=0))`，固定北京时间 2026-12-24 12:00，断言 `todayMentions=1`、`latest.status=failed`、`matched=1`、`items[0].sourceRevision=2`、详情 `evidence=null`、`city=null`。所有读取前后 `inventory(db,3)` 相同。

```python
# personal-core/tests/test_feed_paging.py
import unittest
from feed.paging import due_kind,offset_for,token,fold


class PagingTest(unittest.TestCase):
    def test_calendar(self):
        def status(d):
            return due_kind({'deadlineKind':'date','deadlineDate':d},'2026-12-26')
        self.assertEqual([status(x) for x in ['2026-12-25','2026-12-26','2027-01-01','2027-01-02']],
                         ['past','week','week','future'])
        self.assertEqual(fold(' Python '),'python')

    def test_cursor(self):
        f={'view':'saved','limit':15}
        c=token('a',f,15)
        self.assertEqual(offset_for(c,'a',f),15)
        with self.assertRaisesRegex(ValueError,'snapshot_changed'):
            offset_for(c,'b',f)
        with self.assertRaisesRegex(ValueError,'invalid'):
            offset_for(c,'a',dict(f,limit=20))
```

- [ ] 实现读 SQL，保留**当日曾出现**与**当前修订证据**两条独立关联。先写 `HEADS`，位置 0–13 依 SELECT 顺序，不让索引散落 UI。正式版封装为不可变记录或有别名的映射。`jobs-v1` 为 v3 唯一来源；遇到新 kind/source 先重审。

```python
# personal-core/feed/projection.py
HEADS = '''
WITH reported AS (
  SELECT DISTINCT o.item_id FROM feed_run d JOIN feed_observation o USING(run_id)
  WHERE d.source='jobs-v1' AND d.report_day=:day AND d.status!='failed' AND o.evidence IS NOT NULL
), current_evidence AS (
  SELECT o.item_id, o.revision, o.evidence, r.report_day, r.seq,
         row_number() OVER (PARTITION BY o.item_id ORDER BY r.seq DESC) AS rn
  FROM feed_observation o JOIN feed_item i USING(item_id,revision) JOIN feed_run r USING(run_id)
  WHERE o.evidence IS NOT NULL AND r.status!='failed'
)
SELECT i.item_id,i.revision,v.payload,e.evidence,e.report_day,
       coalesce(u.saved,0),coalesce(u.read_state,'unread'),coalesce(u.revision,0),
       t.item_id IS NOT NULL,prev.payload,chg.seq,chg.report_day,
       (SELECT count(*) FROM position p WHERE p.item_id=i.item_id),e.seq
FROM feed_item i JOIN feed_revision v USING(item_id,revision)
JOIN feed_run chg ON chg.run_id=v.run_id
LEFT JOIN feed_revision prev ON prev.item_id=i.item_id AND prev.revision=i.revision-1
LEFT JOIN feed_user u ON i.item_id=u.item_id
LEFT JOIN reported t ON t.item_id=i.item_id
LEFT JOIN current_evidence e ON e.item_id=i.item_id AND e.rn=1
WHERE i.kind='job' ORDER BY i.item_id LIMIT 10001
'''
```

- [ ] 只向下列函数传白名单校验后的规范参数：默认 view=brief；简报只接受 group 不接受显式 sort，其他视图拒绝 group，默认 sort=recent；校验 intent（缺省不过滤）和 limit，空关键词去掉，`unknownCity` 解析成 bool，cursor 不参与 filters 摘要。当库升级 v4，`writable_schema` 按**实际库版本而非是否开放写权限**设定。`unknown` 截止枚举与 26 一致。

```python
# personal-core/feed/paging.py
import base64
import json
from datetime import date
from unicodedata import normalize
from .batch import encode, sha


def stamp(db, day, *, writable_schema):
    feed = db.execute("SELECT coalesce(max(seq),0) FROM feed_run WHERE source='jobs-v1'").fetchone()[0]
    user = db.execute('SELECT coalesce(max(seq),0) FROM feed_receipt').fetchone()[0] if writable_schema else 0
    return sha(encode(['discover-brief-v1',day,feed,user]).encode())


def token(snapshot, filters, offset):
    raw = encode([snapshot,sha(encode(filters).encode()),offset]).encode()
    return base64.urlsafe_b64encode(raw).decode()


def offset_for(cursor, snapshot, filters):
    if cursor is None:
        return 0
    try:
        if not 0 < len(cursor) <= 512:
            raise ValueError('size')
        s,h,n = json.loads(base64.b64decode(cursor,altchars=b'-_',validate=True).decode())
        if type(n) is not int or not 0 < n <= 10000 or type(s) is not str or type(h) is not str:
            raise ValueError('shape')
        if token(s,filters,n)!=cursor:
            raise ValueError('query')
    except (TypeError,ValueError,RecursionError):
        raise ValueError('invalid') from None
    if s!=snapshot:
        raise ValueError('snapshot_changed')
    return n


def due_kind(payload, day):
    if payload['deadlineKind']!='date':
        return {'long_term':'long','until_filled':'filled','unknown':'unknown'}[payload['deadlineKind']]
    diff = (date.fromisoformat(payload['deadlineDate'])-date.fromisoformat(day)).days
    return 'past' if diff<0 else 'week' if diff<7 else 'future'


def fold(text):
    return normalize('NFC',text.strip()).casefold()


GROUPS = ('due','changed','fresh','later')
INTENTS = ('none','interested','investigate','intend_apply','not_now')


def intents_for(db, *, v4):
    if not v4:
        return {}
    data = dict(db.execute('SELECT item_id,intent FROM feed_intent LIMIT 10001'))
    if len(data)>10000 or any(v not in INTENTS[1:] for v in data.values()):
        raise ValueError('bad_intents')
    return data


def brief_group(row, day, intent):
    if intent=='not_now':
        return None
    tracked = bool(row[5]) or intent in INTENTS[1:4]
    payload = json.loads(row[2])
    if tracked and due_kind(payload,day)=='week':
        return 'due'
    if tracked and row[9] and row[11]==day:
        old = json.loads(row[9])
        if any(old[k]!=payload[k] for k in ('title','org','deadlineRaw')):
            return 'changed'
    if payload['firstSeenDate']==day:
        return 'fresh'
    return 'later' if row[6]=='later' else None


def select_rows(rows, filters, day, intents):
    brief = filters['view']=='brief'
    counts = dict.fromkeys(GROUPS,0) if brief else None
    selected = []
    for row in rows:
        intent = intents.get(row[0],'none')
        if filters.get('intent',intent)!=intent or not matches(row,filters,day):
            continue
        group = brief_group(row,day,intent)
        if brief:
            if not group:
                continue
            counts[group] += 1
            if filters.get('group',group)!=group:
                continue
            key = (GROUPS.index(group),*sort_key(row,'deadline' if group=='due' else 'recent',day))
        else:
            key = sort_key(row,filters.get('sort','recent'),day)
        selected.append((key,row,intent,group))
    selected.sort(key=lambda x:x[0])
    return counts,[(r,i,g) for _,r,i,g in selected]


def matches(row, filters, day):
    payload = json.loads(row[2]); ev = json.loads(row[3]) if row[3] else {}
    city = ev.get('city')
    if filters.get('unknownCity') and city is not None:
        return False
    if filters.get('city') and city!=filters['city']:
        return False
    if filters.get('due') and due_kind(payload,day)!=filters['due']:
        return False
    if not {'brief':True,'all':True,'today':bool(row[8]),'saved':bool(row[5]),'later':row[6]=='later'}[filters['view']]:
        return False
    needle = fold(filters.get('q',''))
    return any(needle in fold(v) for v in (payload['title'],payload['org'],ev.get('requirement') or ''))


def sort_key(row, order, day):
    tail = (-max(row[10],row[13] or 0),-row[0])
    if order=='recent':
        return tail
    raw = json.loads(row[2])['deadlineDate']
    if not raw:
        return (1,0,*tail)
    ordinal = date.fromisoformat(raw).toordinal()
    return (0,ordinal,*tail) if raw>=day else (2,-ordinal,*tail)
```

- [ ] 组装 `reader.py`：`with closing(connect(root)) as db` → `BEGIN` → `day = now.astimezone(ZoneInfo('Asia/Shanghai')).date().isoformat()` → `stamp()` → `offset_for()` → `db.execute(HEADS,{'day':day}).fetchall()`。超过 10000、SQL 异常、损坏 JSON、身份/URL 不一致或快照断链直接 503，不过滤坏记录后报完整。核对 `SELECT count(*) FROM feed_item WHERE kind='job'` 与行数相同。校验 `itemId`、标题、机构、日期和长度沿用 23。`verified_at/source_url` 在详情额外按 ID 查询；上一版原文与当前日期比较产生 `changed`，初版无变更。
- [ ] 在同一读快照完成摘要。最新报告 `SELECT * FROM feed_run WHERE source='jobs-v1' ORDER BY seq DESC LIMIT 1`，`result` 取 `reported/observed/inserted/revised/issues`，封套字段用列；`lastUsableAt` 条件增加 `status!='failed'`。`todayMentions=sum(r[8] for r in rows)`；保存的截止变更先按 26 全库求和。之后 `counts,selected=select_rows(rows,filters,day,intents_for(db,v4=version==4))`，返回 `briefCounts=counts`；列表和详情均回填 `intent` 与 `briefGroup`（详情从相同快照调用 `brief_group`），切 `selected[start:start+limit]`，只有仍有下一页时生成 `token(snapshot,filters,start+limit)`。详情只返回当前职位 ID、可读标签和 `EXISTS(SELECT 1 FROM application_ref a WHERE a.position_id=p.position_id)`，不暴露 note_ref、完整批次原文或路径。关读连接后再编码响应。
- [ ] `coretest 'test_feed_*.py'`。补同日多批、未知/缺报、部分覆盖、投递失败、跨北京时间午夜、年末七日、两职位不重复、条目 2^53+1、筛选命中第二页、相同排序值无掉行、并发导入后旧游标 409、损坏库拒绝。用 5000 条、3 次快照、每次 50 条证据测总查询与序列化，验证 128 KiB 上限；超过预算不准悄悄裁剪。

## R2｜Core 与 Next 的只读垂直接入

**Files:** Core `service/feed_app.py`、`tests/test_feed_service.py`、`tests/fixtures/feed/cases.json`；Web `src/lib/{feed-contract,feed-client,feed-handler}.ts`、`src/app/api/feed/{route.ts,[itemId]/route.ts}`、`tests/{feed-contract,feed-routes,feed-loopback}.test.mjs`。`make_feed_app(root,authorize,clock)`；Web 导出 `handleFeedRead(request, target, deps)`，target 是固定判别联合 `{kind:'list'} | {kind:'detail';itemId:string}`，W2 再加回执。不得传任意 path。

- [ ] 先建立 Python/TS 共用 fixture，至少有 `empty-store`、`complete-zero`、`partial-unknown`、`failed-history`、`duplicate-id`、`wrong-day`、`wrong-case`、`over-limit`、`two-positions`、`bad-deadline`。例如完整空库的合法响应：

```json
{"asOfDay":"2026-12-25","snapshot":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","latest":null,"lastUsableAt":null,"todayMentions":0,"savedDeadlineChanges":0,"briefCounts":{"due":0,"changed":0,"fresh":0,"later":0},"matched":0,"items":[],"next":null}
```

- [ ] `coretest test_feed_service.py`、`webtest tests/feed-contract.test.mjs tests/feed-routes.test.mjs` 先红。用依赖注入计数器验证：未登录拒绝→0 上游调用；读关闭→503 且 0 调用；只有 read token 时合法查询恰好一次；错误 itemId、未知字段、重复参数、查询过长为 400/413；非 `feed.read` 的 Core 身份拒绝且 0 业务读取。
- [ ] 按 [26 §3](26-b1c-design.md) 两端各自解析与校验。在 `feed-client.ts` 按 `core-client.ts` 的有界流读取/超时模式实现 `readFeedResponse(response,signal)`，不要把 `validateToday` 用于 feed。超时预算包含读取正文，上游不理 abort 也必须停止等待。应用只返回稳定码；上游 401 不结束 Web 会话。服务未配置时页面可返回诚实错误，不能返回空 Page。
- [ ] 路由入口模式如下。详情用同样入口并按本地 Next 文档 `await context.params`，在 handler 里把十进制字符串限定为允许范围。身份、开关、固定路径参数、业务响应校验全部集中到 handler，不能漏掉一个动态路由。

```ts
// Web/src/app/api/feed/route.ts
import type { NextRequest } from 'next/server';
import { guardApi } from '@/lib/auth';
import { handleFeedRead } from '@/lib/feed-handler';
export function GET(request: NextRequest) {
  return handleFeedRead(request, {kind:'list'}, {guard: (r) => guardApi(r)});
}
```

- [ ] 只在回环获批后按 `tests/core-loopback.test.mjs` 的可销毁宿主接上真实 WSGI + Web handler。`webtest tests/feed-loopback.test.mjs` 断言：列表/详情同快照、128 KiB+1 拒绝、慢响应、错 ID、非法 UTF-8、重定向、上游停机、端口释放。所有响应不缓存；不改当前 `today_app`。

## R3｜个性化简报、只读页面与原导航兼容

**Files:** Web `src/app/(workspace)/discover/page.tsx`、`src/features/discover/{model.ts,use-feed.ts,discover-view.tsx,job-list.tsx,job-detail.tsx,filter-dialog.tsx,discover.module.css}`、`src/components/app-shell/{workspace-shell,app-nav}.tsx`、`navigation-config.ts`（同目录）、`tests/{discover-model,workspace-navigation}.test.mjs`、`tests/e2e/discover.spec.ts`。先读 [原型](prototypes/b1c-discover.html) 与 25，不整文件搬入 app。

- [ ] 先运行 `webtest tests/discover-model.test.mjs` 预期缺模块。下列 `previewNote` 与最后一个测试在 W3 启用，R3 只用 summary 与 sourceLink。纯函数只接收已校验的契约值，展示时间与 delivery 失败另渲染。

```js
// inspirations-farm-app/tests/discover-model.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {summary,sourceLink,previewNote} from '../src/features/discover/model.ts';
const day='2026-12-25', head={reportDay:day,status:'complete',delivery:'failed',reported:0};
test('explicit zero only; delivery is orthogonal',()=>{
  assert.match(summary(day,head,0),/明确/);
  assert.match(summary(day,head,2),/曾提及 2/);
  for(const h of [null,{...head,status:'failed'},{...head,status:'partial'},{...head,reportDay:'2026-12-24'}])
    assert.doesNotMatch(summary(day,h,0),/明确/);
});
test('links are passive and original',()=>{
  for (const bad of ['file:///demo','https://a:b@example.invalid','not a url','//example.invalid'])
    assert.equal(sourceLink(bad),null);
  let ok='https://example.invalid/?x=%2f&y=2';assert.equal(sourceLink(ok),ok);
});
test('preview does not set an application status',()=>{
  const text=previewNote({positionId:'00000000-0000-4000-8000-000000000123',
    source:'https://example.invalid/ad/1',city:'A:\n---\nB',deadlineDate:null});
  assert.equal(text.split('\n').filter(s=>s==='---').length,2);
  assert.match(text,/application_status: null/);assert.match(text,/deadline: null/);
});
```

```ts
// inspirations-farm-app/src/features/discover/model.ts
export type JobHeader = {
  reportDay: string; status: 'complete'|'partial'|'failed'; delivery: 'failed'|'sent'|'unknown'|'skipped';
  reported: number;
};
export function summary(today: string, latest: JobHeader|null, mentions: number) {
  if (!latest) return '尚未同步';
  if (latest.reportDay !== today) return '今日尚无可靠报告';
  if (latest.status === 'failed') return '本次采集失败';
  if (latest.status === 'partial') return `覆盖不全 · 今日已匹配 ${mentions} 条`;
  if (mentions > 0) return `今日日报曾提及 ${mentions} 条公告`;
  return latest.reported === 0 ? '今日日报明确为 0 条' : '结果待核对';
}
export function sourceLink(raw: string): string | null {
  if (!/^https?:\/\//i.test(raw) || /[\s\\\u0000-\u001f\u007f]/u.test(raw)) return null;
  try {
    const u = new URL(raw);
    return u.hostname && !u.username && !u.password ? raw : null;
  } catch { return null; }
}
export function previewNote(p: {
  positionId: string; source: string; city: string|null; deadlineDate: string|null;
}) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(p.positionId) || !sourceLink(p.source)) throw Error('invalid');
  const atom = (s: string|null) => JSON.stringify(s).replace(/[\u0085\u2028\u2029]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0'));
  return ['---','type: research-application',`position_id: ${atom(p.positionId)}`,
    `source_url: ${atom(p.source)}`,`city: ${atom(p.city)}`,`deadline: ${atom(p.deadlineDate)}`,
    'application_status: null','next_step: null','---','','# 申请记录','','## 我的判断',''].join('\n');
}
```

- [ ] `navigation-config.ts` 保留 `WORKSPACE_NAV` 三入口作为关闭基线，扩展 `WorkspaceIconId` 加 `compass`、href 加 `/discover`；`workspaceNav(enabled)` 按 25 顺序给出新数组，`app-nav.tsx` 映射 `Compass`。`WorkspaceShell` 服务端只传公开开关布尔值，两种导航用相同配置，探索链接禁预取；新页服务端关闭时不挂数据控制器。保留“记一笔”、主题、退出、逻辑日与 PendingProvider。`workspace-navigation.test.mjs` 原 3 个断言语义保留，新增 `assert.deepEqual(workspaceNav(true).map(x=>x.href),['/','/discover','/inspirations','/jottings'])` 及关闭还原、图标、唯一性。
- [ ] 在 `src/features/discover/brief-summary.tsx` 实现 25 §4，首访简报，简报/全部/今日日报/收藏/稍后读共五个**内部视图**，工作区导航仍是四个。简报固定排序，四个分组按钮显示服务端完整去重数，`aria-pressed` 支持单选/取消，切换后首屏重读，不用已加载的条目数代替组数。非简报隐藏分组、恢复普通排序。条目显示主因与意图；“暂不考虑”可从全部筛选找回。空简报保留覆盖提示和全部入口。v3 只读没有意图写控件，v4 只读仍展示已存意图。多次切换不改实际状态。
- [ ] `useFeed` 只有 `idle/loading/ready/failed`，另存 `refreshing` 与最后成功时间；列表和详情各自用 AbortController 与递增代次。过滤、跨日、登出、离开时取消旧请求；迟到响应需同时比对 generation、查询键、选中项及快照。搜索防抖 250ms，IME 组合结束后才请求。筛选重置 cursor；加载更多遇 409 返回首屏刷新，不重复追加；无网络保留内存旧值并禁写。北京时间午夜和页面恢复重新取自然日，不触碰日记 `viewDate`。
- [ ] 桌面默认首条只读，点行才 push `?item=`。手机返回以及浏览器返回恢复内存筛选、条目锚点和焦点；直达缺失项显示 404，不能拿首条顶替。每次回读后先判断当前项仍在视图，再决定留详情或回列表；不在重载中跳首行。筛选对话框挂到 body，复用 `Web/src/lib/modal-focus.ts`，确保 header/nav/main inert 时对话框自身不在 main。焦点循环、互斥、Esc、取消、放大和长标题是必要用例。
- [ ] `webtest tests/workspace-navigation.test.mjs tests/discover-model.test.mjs`。按 E 的场景先验只读部分，所有列表、切页、选择、外链展示不得发 POST。不改现有页面密度、默认开关和 A1c 时钟。**在此交付只读预览，未获 v4 批准停止。**

## W0｜修复存储门槛，再批准升级

**Files:** Core `farm_core/{store,snapshot,migrations,feed_schema}.py`、`tests/{test_store,test_snapshot,test_job_upgrade}.py`。不变更既有 v1–v3 固定 DDL 与源库。

- [ ] 基线 `165fccb` 中，`snapshot._check` 比较返回值只有 `core_meta`；`verify_version` 对业务表主要查表名和 `report_history` 名称，无法代替结构校验。先用两个**内容不同但同结构**的合成 v3 库验证 `_check(a,3)!=_check(b,3)`；同名错误索引 `DROP INDEX report_history` 后 `CREATE INDEX report_history ON feed_observation(run_id)` 必须使 `connect` 拒绝；同名无约束表也拒绝。`coretest test_snapshot.py`、`coretest test_store.py` 先红。
- [ ] `_check` 保留完整性与外键校验，v1 用原 meta，v2 起返回 `inventory(db,version)`；`verify_version` 以 `SCHEMAS[version]` 在独立内存库生成参照，按名核对 `sqlite_master` 中非内部表、索引及 SQL、必要外键与唯一性。按版本缓存预期结构，非每请求重建库。不要执行源库提供的 SQL，不在探针跑全表摘要。通过已有历史 v1/v2 固定 fixture，新 v4 表不能混进旧版清单。
- [ ] 复核 `upgrade_copy` 源/备份/目标互不包含、目标父级私有、旧库只读、旧文件字节不变、重复目标不覆盖。核对 1→2 维护入口中对原件的 `wal_checkpoint(TRUNCATE)` 处理，不能把会改写原件的动作作为只读升级前置。测试目标重复、空间不足、故障 DDL 回滚、无旧目标覆盖。`coretest 'test*.py'` 全量绿后才许可 W1；若历史版本实际不符，先更新方案。

## W1｜候选 v3→v4 个人意图与回执迁移

**Files:** Core 新建 `farm_core/feed_v4.py`，修改 W0 四个模块及 `tests/test_feed_upgrade.py`、`tests/test_health.py`。`upgrade_feed_commands(source,backup_dir,target)` 只在预检合格的维护副本执行。发现版本占用则停。

- [ ] 先在隔离 v3 放入 A1c 日程、操作回执、两批招聘、收藏、两个 position 和引用哨兵。记录 `inventory(db,3)` 与源文件字节；测试新入口先红。第三条 DDL 失败后无新目标，旧库与可恢复备份保留；重复、v2 源和高版本拒绝。

```python
# personal-core/farm_core/feed_v4.py
V4 = (
    '''CREATE TABLE feed_receipt (
        seq INTEGER PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE,
        request_digest TEXT NOT NULL, item_id INTEGER NOT NULL REFERENCES feed_item(item_id),
        applied_rev INTEGER NOT NULL CHECK(applied_rev>0),
        result TEXT NOT NULL, applied_at_utc TEXT NOT NULL,
        UNIQUE(item_id,applied_rev))''',
    '''CREATE TABLE feed_intent (
        item_id INTEGER PRIMARY KEY REFERENCES feed_user(item_id),
        intent TEXT NOT NULL CHECK(intent IN ('interested','investigate','intend_apply','not_now')))''',
    'CREATE INDEX feed_day ON feed_run(source,report_day,seq)',
    'CREATE INDEX positions_by_item ON position(item_id,position_id)',
)


def apply_v4(db):
    if not db.in_transaction or db.execute('PRAGMA user_version').fetchone() != (3,):
        raise ValueError('expected_v3_copy')
    for sql in V4:
        db.execute(sql)
    db.execute('PRAGMA user_version=4')
```

- [ ] `VERSION=4`，`SCHEMAS[4]=SCHEMAS[3]+V4`，新空库 `initialize` 内 `apply_v3` 后同事务 `apply_v4` 再 `_verify`，既有库禁止自动升级。`inventory` 接受 2/3/4，**仅** version==4 时在原 order 副本新增 `feed_receipt: seq` 与 `feed_intent: item_id`；不改旧版含义。核对 readiness、备份恢复、旧 `upgrade_jobs` 及固定 v3 测试不能靠当前 initialize 假装旧库。

```python
# Core/farm_core/migrations.py 增量
from .feed_v4 import apply_v4
from .feed_schema import inventory


def _upgrade_commands_copy(db):
    prior = inventory(db,3)
    apply_v4(db)
    after = inventory(db,4)
    if inventory(db,3)!=prior or any(after[t][0] for t in ('feed_receipt','feed_intent')):
        raise ValueError('migration_mismatch')


def upgrade_feed_commands(source,backup_dir,target):
    return upgrade_copy(source,backup_dir,target,old=3,new=4,migrate=_upgrade_commands_copy)
```

- [ ] `coretest test_feed_upgrade.py` 和 `coretest 'test*.py'`。备份→新目录恢复→重放旧 schedule 操作、旧 job run，规则、收藏、已确认职位、申请引用无变化；W2 后补重放个人命令及不可用版本测试。任何校验失败不放行写命令。

## W2｜人工状态、职位确认、回执与写 API

**Files:** Core 新建 `feed/commands.py`、`tests/test_discover.py`，扩展 R2 `service/feed_app.py` 与 `tests/test_feed_service.py`。Web 扩展 R2 的 handler/client/contract，新增 `src/app/api/feed/[itemId]/{state,positions}/route.ts`、`src/app/api/feed/operations/[operationId]/route.ts` 和 `tests/feed-commands.test.mjs`。

- [ ] 将下面测试放入 Core，从 Core 根做 discover。`coretest test_discover.py` 先红。回执必须先于版本判断；不能 `INSERT OR REPLACE`。用户操作与来源版本互相独立。

```python
# personal-core/tests/test_discover.py
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest
from farm_core.store import initialize,connect
from farm_core.unit_of_work import write
from feed.repository import ingest
from feed.commands import canonical,apply_command
from feed.projection import HEADS
from feed.paging import intents_for,select_rows,stamp
from test_job_batch import batch,ROW
from test_job_digest import DAY,URL,report


class DiscoverTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        initialize(self.root)
        ingest(self.root,*batch(1))

    def run_op(self,n,base,action,value,source=1):
        req = dict(operationId=f'discover-test-{n:04d}',baseRevision=base,
                   sourceRevision=source,action=action,value=value)
        command = canonical(1,req)
        with write(self.root) as db:
            return apply_command(db,*command)

    def heads(self):
        with closing(connect(self.root)) as db:
            db.execute('BEGIN')
            rows = db.execute(HEADS,{'day':DAY}).fetchall()
            self.assertEqual(db.total_changes,0)
            return rows

    def test_identity(self):
        self.run_op(1,0,'save',True)
        a = self.run_op(2,1,'position','行为组')
        b = self.run_op(3,2,'position','影像组')
        self.assertNotEqual(a['positionId'],b['positionId'])
        self.assertEqual(self.run_op(2,1,'position','行为组'),a)
        with self.assertRaisesRegex(ValueError,'position_exists'):
            self.run_op(4,3,'position',' 行为组 ')
        self.assertEqual(len(self.heads()),1)
        self.assertEqual(self.heads()[0][12],2)
        self.assertEqual(self.heads()[0][5:8],(1,'unread',3))

    def test_revisions(self):
        a = self.run_op(1,0,'read','later')
        with self.assertRaisesRegex(ValueError,'operation_conflict'):
            self.run_op(1,0,'save',True)
        with self.assertRaisesRegex(ValueError,'revision_conflict'):
            self.run_op(2,0,'save',True)
        ingest(self.root,*batch(2,[dict(ROW,deadline='2027-01-01')],report()))
        self.assertEqual(self.run_op(1,0,'read','later'),a)
        with self.assertRaisesRegex(ValueError,'revision_conflict'):
            self.run_op(3,1,'save',True)
        row = self.heads()[0]
        self.assertEqual(row[1],2)
        self.assertEqual(row[3:9],(None,None,0,'later',1,1))
        self.run_op(4,1,'save',True,source=2)
        self.assertEqual(self.heads()[0][5:8],(1,'later',2))

    def test_delivery_and_repeat(self):
        ingest(self.root,*batch(2,delivery='failed'))
        ingest(self.root,*batch(3,ok=0))
        self.assertEqual(len(self.heads()),1)
        self.assertEqual(self.heads()[0][13],2)
        self.assertEqual(self.heads()[0][8],1)

    def test_atomic(self):
        cmd = canonical(1,dict(operationId='discover-test-0001',baseRevision=0,
                              sourceRevision=1,action='position',value='甲'))
        with self.assertRaises(sqlite3.IntegrityError), write(self.root) as db:
            db.execute("""CREATE TEMP TRIGGER stop BEFORE INSERT ON feed_receipt
                          BEGIN SELECT RAISE(ABORT,'fixture'); END""")
            apply_command(db,*cmd)
        self.assertEqual(self.heads()[0][7],0)
        self.assertEqual(self.heads()[0][12],0)

    def test_intent_is_not_action(self):
        self.run_op(1,0,'save',True)
        self.run_op(2,1,'read','later')
        a = self.run_op(3,2,'intent','intend_apply')
        self.assertEqual(self.run_op(3,2,'intent','intend_apply'),a)
        self.assertEqual(self.heads()[0][5:8],(1,'later',3))
        with closing(connect(self.root)) as db:
            original = stamp(db,DAY,writable_schema=True)
            self.assertEqual(intents_for(db,v4=True),{1:'intend_apply'})
            for table in ('position','application_ref','schedule_rule'):
                self.assertEqual(db.execute('SELECT count(*) FROM '+table).fetchone(),(0,))
        self.run_op(4,3,'intent','not_now')
        with closing(connect(self.root)) as db:
            self.assertNotEqual(stamp(db,DAY,writable_schema=True),original)
            intents = intents_for(db,v4=True)
        self.assertEqual(select_rows(self.heads(),{'view':'brief'},DAY,intents)[1],[])
        self.assertEqual(len(select_rows(self.heads(),{'view':'saved','intent':'not_now'},DAY,intents)[1]),1)
        self.run_op(5,4,'intent','none')
        self.assertEqual(self.heads()[0][5:8],(1,'later',5))
        with closing(connect(self.root)) as db:
            self.assertEqual(intents_for(db,v4=True),{})

    def test_brief_priority(self):
        fresh = dict(ROW,first_seen=DAY,deadline=DAY)
        ingest(self.root,*batch(2,[dict(ROW,title='修订'),dict(fresh,url=URL+'?a'),
            dict(fresh,url=URL+'?b'),dict(ROW,url=URL+'?c')],report()))
        self.run_op(1,0,'intent','investigate',source=2)
        for n,item,action,value in [(2,2,'intent','interested'),(3,3,'read','later'),(4,4,'read','later')]:
            req = dict(operationId=f'discover-test-{n:04d}',baseRevision=0,
                       sourceRevision=1,action=action,value=value)
            with write(self.root) as db:
                apply_command(db,*canonical(item,req))
        with closing(connect(self.root)) as db:
            intents = intents_for(db,v4=True)
        counts,rows = select_rows(self.heads(),{'view':'brief'},DAY,intents)
        self.assertEqual(counts,dict(due=1,changed=1,fresh=1,later=1))
        self.assertEqual([row[0][0] for row in rows],[2,1,3,4])
        narrowed,one = select_rows(self.heads(),{'view':'brief','group':'fresh'},DAY,intents)
        self.assertEqual(narrowed,counts)
        self.assertEqual([row[0][0] for row in one],[3])

    def test_validation(self):
        for action,v in [('intent','applied'),('intent',True),('save',1),('read','applied'),('position','   '),('position','x\ny')]:
            with self.assertRaisesRegex(ValueError,'invalid'):
                self.run_op(1,0,action,v)
```

- [ ] 在可信入口解析原始 JSON，拒绝重复键和非有限值，路由与 action 必须匹配。仅接受下列 `canonical` 的返回值，不接受客户端传入摘要。生成命令后才进入 `with write(root) as db: receipt=apply_command(db,*command)`，退出事务后再响应。读取回执用 `connect(root)` 和绑定参数 `SELECT result FROM feed_receipt WHERE operation_id=?`。

```python
# personal-core/feed/commands.py
from datetime import datetime, timezone
import json
import re
import unicodedata
from uuid import uuid4
from .batch import encode, sha
from .paging import INTENTS


def canonical(item, data):
    fields = {'operationId','baseRevision','sourceRevision','action','value'}
    if (type(item) is not int or not 0 < item < 2**63 or type(data) is not dict or set(data)!=fields
        or type(data['operationId']) is not str
        or not re.fullmatch(r'[A-Za-z0-9_-]{16,80}',data['operationId'])
        or any(type(data[k]) is not int or not 0 <= data[k] < 2**53
               for k in ('baseRevision','sourceRevision')) or data['sourceRevision']==0):
        raise ValueError('invalid')
    action, value = data['action'], data['value']
    if action == 'save' and type(value) is bool:
        pass
    elif action == 'read' and value in ('unread','read','later'):
        pass
    elif action == 'intent' and type(value) is str and value in INTENTS:
        pass
    elif action == 'position' and type(value) is str:
        value = unicodedata.normalize('NFC',value.strip())
        if not 1 <= len(value) <= 64 or any(unicodedata.category(c)[0]=='C' or c in '\u2028\u2029' for c in value):
            raise ValueError('invalid')
    else:
        raise ValueError('invalid')
    command = dict(data,value=value,itemId=str(item))
    return command, sha(encode(['feed-command-v1',command]).encode())


def apply_command(db, command, digest):
    if not db.in_transaction:
        raise RuntimeError('transaction_required')
    op = command['operationId']
    previous = db.execute('SELECT request_digest,result FROM feed_receipt WHERE operation_id=?',(op,)).fetchone()
    if previous:
        if previous[0]!=digest:
            raise ValueError('operation_conflict')
        return json.loads(previous[1])
    item = int(command['itemId'])
    row = db.execute('''SELECT i.revision,coalesce(u.revision,0),coalesce(u.saved,0),
          coalesce(u.read_state,'unread') FROM feed_item i LEFT JOIN feed_user u USING(item_id)
          WHERE i.kind='job' AND i.item_id=?''',(item,)).fetchone()
    if not row:
        raise ValueError('not_found')
    source, base, saved, state = row
    if (source,base)!=(command['sourceRevision'],command['baseRevision']):
        raise ValueError('revision_conflict')
    position = None
    action, value = command['action'],command['value']
    if action=='save':
        saved = int(value)
    elif action=='read':
        state = value
    elif action=='intent':
        pass  # 先创建/推进 feed_user，后写外键子表
    elif action=='position':
        key = 'manual:'+value
        if db.execute('SELECT 1 FROM position WHERE item_id=? AND source_position_key=?',(item,key)).fetchone():
            raise ValueError('position_exists')
        if db.execute('SELECT count(*) FROM position WHERE item_id=?',(item,)).fetchone()[0]>=12:
            raise ValueError('position_limit')
        position = str(uuid4())
        db.execute('INSERT INTO position(position_id,item_id,source_position_key) VALUES(?,?,?)',(position,item,key))
    else:
        raise ValueError('invalid')
    if not base:
        db.execute('INSERT INTO feed_user(item_id,saved,read_state,revision) VALUES(?,?,?,1)',(item,saved,state))
    elif db.execute('''UPDATE feed_user SET saved=?,read_state=?,revision=revision+1
                       WHERE item_id=? AND revision=?''',(saved,state,item,base)).rowcount!=1:
        raise ValueError('revision_conflict')
    if action=='intent':
        if value=='none':
            db.execute('DELETE FROM feed_intent WHERE item_id=?',(item,))
        else:
            db.execute('''INSERT INTO feed_intent(item_id,intent) VALUES(?,?)
                          ON CONFLICT(item_id) DO UPDATE SET intent=excluded.intent''',(item,value))
    result = dict(operationId=op,itemId=str(item),appliedRevision=base+1,positionId=position)
    db.execute('''INSERT INTO feed_receipt(operation_id,request_digest,item_id,applied_rev,result,applied_at_utc)
                  VALUES(?,?,?,?,?,?)''',(op,digest,item,base+1,encode(result),datetime.now(timezone.utc).isoformat()))
    return result
```

- [ ] `coretest test_discover.py`，7 项通过后补：已有 `archive_ref` 和 `application_ref` 不变、两个同基线并发只有一次提交、同 ID 重放、上限 12、位置名称规范化重复、锁争用、断开后核对、恢复后相同回执。`coretest test_feed_service.py` 覆盖 read/write 范围、体积、无授权零业务调用，W2 对 `/state` 的 position、`/positions` 的 save 都返回 400。
- [ ] Next 动态 POST 模式如下，另一个路由只换成 `positions` 常量；`handleFeedWrite` 必须检查读写双开关与配置。传输命令用有界原始字节解析和校验，不能因 Web 的 `JSON.parse` 吞重复键后再编码绕开 Core 严格解析。响应必须同时核对命令身份、目标和回执类型。GET 回执即使写开关已关闭也允许授权核对。

```ts
// Web/src/app/api/feed/[itemId]/state/route.ts
import type { NextRequest } from 'next/server';
import { guardApi } from '@/lib/auth';
import { handleFeedWrite } from '@/lib/feed-handler';
export async function POST(request: NextRequest, ctx: {params: Promise<{itemId:string}>}) {
  const {itemId}=await ctx.params;
  return handleFeedWrite(request, {kind:'state',itemId}, {guard:r=>guardApi(r,{mutation:true})});
}
```

- [ ] `webtest tests/feed-commands.test.mjs tests/feed-routes.test.mjs`。断言开启只读、未登录、错误参数不会上游写；每次明确点击最多一次 POST，无自动重试，无 Git、日记、通知或模型上游调用。测丢响应后 GET 与 404 未知，回执错 ID 不得成功。

## W3｜交互接入与 Obsidian 预览

**Files:** Web `src/features/discover/{feed-intents.tsx,position-dialog.tsx,preview-dialog.tsx,job-detail.tsx,job-list.tsx,use-feed.ts,model.ts}`、`src/components/app-shell/workspace-shell.tsx`、`tests/{discover-model,feed-intents}.test.mjs`、`tests/e2e/discover.spec.ts`。不扩展 Git 类型。

- [ ] 先测下列状态转换；复用 `src/lib/operation-id.ts` 的单次 ID，保持 16–80 字符合同。按工作区创建实例，使用同步 `reserve` 先于 await，不能仅靠异步 setState 防重复点击。跨页面在 Shell 显示核对提示，成功只刷新当前 feed，不打断专注或捕获。

```text
idle → reserve(itemId,operationId,body) → sending（锁定）
sending + 有效回执 → confirmed → 解除锁 → 回读当前版本；读取失败单独提示
sending + 明确拒绝/冲突 → 解锁 → 保留输入、刷新后人工重确认（新 ID）
sending + 结果未知 → pending（保留原 ID，禁止第二次 POST）
pending + 核对 GET 404/超时/错误目标 → pending
pending + 核对 GET 有效回执 → confirmed；旧回执不得倒灌到新版本
```

- [ ] 详情加入“我的意图”单选（含未标记），选择只发 `/state` 的 `intent` 目标值，禁止串联任何代理、笔记或职位动作。操作未决保持旧显示，核对成功后重读简报和分组数，移出时提示在全部中恢复。每个控件显式设置目标值和 `aria-pressed`，不自动标已读；保存和阅读独立。职位先核对来源、显示名称和不可删除告知，确认后才调接口；取消、空名称、组合输入、重复名称不发新写。提交后必须从新详情取得稳定 UUID 才允许预览，禁止客户端临时 ID。
- [ ] 启用 R3 的 `previewNote` 和第三条测试；按 26 核对位置所属、已关联阻止、URL、明确日期与 city。对话框额外显示职位和来源标题作为文本（不直接拼到 Markdown）；仅只读全选/主动复制。浏览器复制失败保留文本，禁止伪报已归档。复跑 `webtest tests/discover-model.test.mjs tests/feed-intents.test.mjs` 和以下 E 场景。

## E｜联合验收与停止条件

**Files:** `Web/tests/e2e/discover.spec.ts`；在 V2 目录新建实际日期命名的 `YYYY-MM-DD-b1c-verification.md`，分开记录产品测试与原型测试，禁止修改历史证据。测试应同时有 UI 合成响应及一个真实回环 handler 数据流，不能只测截图。

| 编号 | 操作 | 必须断言 |
|---|---|---|
| D01 开关与导航 | 关闭/开启、直接访问四条旧新链接、手机点击、Tab | 关闭恰好原三入口，今日与未登录请求对 Core feed 均为零；不出现空页面导航 |
| D02 日报与修订 | 同日重复报告、缺报、过期、失败、飞书失败、改截止但不在日报 | 结果分支不同，按公告去重，旧城市不带到新版，未知核验时间不伪造 |
| D03 筛选与返回 | 匹配第 2 页、换词、延迟旧请求、选详情、浏览器返回、空筛选 | 全量筛选而非仅当前页；滚动、焦点、查询不丢；过期 cursor 不重复项 |
| D04 收藏与阅读 | 两标签改同一条、连点、收藏后稍后读再标已读、取消末项收藏 | 一次意图一次提交，冲突不覆盖、收藏仍独立、被移除时不跳错详情 |
| D05 一公告多职位 | 确认两个职位、重名、预览不同 ID、已关联位置、外链异常 | 公告 1、职位 2、实际申请未知；预览/复制不写，0 Git/模型/飞书/真实源 |
| D06 故障与核对 | 断服务、超时、丢回执、切换到杂记再回来、404 再查到 | 只核对原 ID，无第二个 POST，扩展不阻断日记、专注、捕获；不能因上游错误登出 |
| D07 移动与主题 | 320/360/390、桌面 ≥1024，自动和手动主题、200% 放大、IME、键盘、Esc | 无遮挡、单模态、返回焦点、无草稿丢失；鸿蒙实机未测则 not-run |
| D08 升级恢复 | v3→v4，输入新个人命令、备份、恢复新目录，重放三种回执 | 原日程、来源、职位、申请引用与个人回执一致；停写后仍能核对，关闭后不删数据 |
| D09 个性化简报 | 同一公告临期、修订、首次发现且待读，切组与翻页、跨日、失败 | 只进最高组，四组数与分页前结果一致，过滤与报告口径分开，失败不误报零 |
| D10 意图隔离 | 逐个选择四项、清空、重采、冲突、核对、恢复 | 收藏/阅读不变，暂不考虑只退出简报，恢复后可找回；未触发投递、笔记、检索或创建任务 |

- [ ] 先按当前 Playwright 配置确认是否会触达远端或请求真实登录。只在隔离环境获批后跑 E2E；未获批标 not-run，不能换成真实仓库。保留 A1c T6、M01–M04、U1/U2、旧三入口和 A1a 零请求回归。根目录执行：

```sh
coretest 'test*.py'
python3 -B -m unittest discover -s ops/hermes -v
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
npm --prefix inspirations-farm-app run test:recovery
(cd inspirations-farm-app && npx --no-install playwright test tests/e2e/discover.spec.ts)
git diff --check
git status -sb -uall
```

- [ ] 报告写明各提交、失败重现、正式迁移版本、表摘要对比是否通过、请求次数、实际设备尺寸与 not-run。出错先关写保留核对，再关展示，保存新库，不回切丢写。等待 Core-0a/0b + A1c + B1b + B1c 联合复核，**不自动启动 B2、真实来源适配或 V13.5 生产验收**。

## 设计试跑边界（2026-12-25）

- 使用 `165fccb` 的 Core 副本和 B1b 合成数据，在临时目录适配新空库初始化以执行候选 `apply_v4`。R1 分页 2 项、W2 事务、意图及简报 SQL 7 项、R3/W3 纯模型 3 项。5000 条虚构公告、连续三批各 50 条证据，投影、筛选、排序得到 5000 条，今日日报关键字“数据”命中 50 条。**不是正式 v3→v4 升级、服务、浏览器产品或灾备验收。**
- 原型：本机 Chromium 159，宽 320/360/390/768/820/1024/1280 × 2 种明暗 × 8 种场景，共 112 个列表状态未见页面横向溢出；320/390/1280 走通四组去重、意图修改与找回、待核对、筛选、收藏、阅读、双职位预览、重复职位拒绝、核对、服务中断和草稿保留。无外部页面请求、无脚本异常。未测鸿蒙、生产 API、真实授权及笔记写入。
