# 20｜Core-0b 隔离只读服务 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline after explicit approval. Steps use checkbox (`- [ ]`) syntax. No production deployment or external traffic.

**Goal:** 让合成的固定安排从本地只读来源经过受限服务和同源 Web 适配器返回；失败时无日记写入、无假空闲。

**Architecture:** Python 业务函数与 WSGI v1 分离；测试宿主只绑定回环临时端口。Next.js 只转发受支持的业务查询，严格验证 Python 与 TS 使用的同一批样例。

**Tech Stack:** 沿用 [15](15-core0a-plan.md) 的 Python 3.11+、SQLite 与现有 Next.js/TS/Node test。**Spec:** [16](16-core0b-contract.md) + [19](19-core0b-design.md)。仅计划，0a 尚未验收；K3 需 19 §2 的运行时批准，K5 在 [22](22-a1c-plan.md) 执行。

**文档片段验证（不是实施验收）**：2026-12-24，临时目录提取 15、20、22 中标注目标路径的 Python/TS/JS 示例，并复制 B1a 两个纯文件；据表生成 14 条共享样例。合计 Python 22/22（包含原 0a 与 B1a 的 15 条、K1 单测内循环 14 例及一次短时回环 HTTP）、Node 17/17，TS 片段 `tsc --strict --noEmit` 通过。回环首轮受限环境禁止套接字，批准后临时运行通过。**没有**实现正式 Next 路由、部署身份、远程连接或验证实际服务；下列清单仍未执行。

## Global Constraints

- 从仓库根工作。先核对 `git status -sb -uall`、`git log -1 --oneline`、应用 AGENTS/CLAUDE、安装版本 Next 路由指南与 0a 验收记录。版本或接口不同先列差异。禁止修改 `ops/hermes/`、生产配置、真实知识库、B1a、页面组件或 SW，不安装依赖，不提前开公网、启用规则或调用模型。
- 下文为应先固化的测试及关键实现片段。路径 `personal-core/` 以下简称 Core，`inspirations-farm-app/` 以下简称 Web。每项记录失败原因再最小实现，不能用“测试未发现”冒充红灯。各阶段仅获准才提交。合成数据只在临时目录或 `tests/fixtures/today`；不得把临时 HTTP 测试服务放入产品启动流程。

```sh
coretest() { (cd personal-core && python3 -B -m unittest discover -s tests -p "$1" -v); }
webtest() { (cd inspirations-farm-app && node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs --test "$@"); }
coretest 'test*.py'
```

## K1｜跨语言只读契约

**Files:** Core `farm_core/today.py`、`tests/test_today_contract.py`、`tests/fixtures/today/cases.json`；Web `src/lib/today-contract.ts`、`tests/today-contract.test.mjs`。输入为目标日和已解析对象，输出为验证后的排序结果，错误整体拒绝。不得在浏览器导入 Python 或服务端模块。

- [ ] 将 [19 §3](19-core0b-design.md) 的单点响应作为基准，按下表生成共享 JSON 数组，条目形状 `{name, target, body, accepted}`。先测缺模块，再有意令校验器恒通过，确认负例确实被执行。两个套件要求用例名称唯一并恰好覆盖下列 14 个场景；不从 Core 正式模块加载 fixture。

| 名称 | 对基准的独立变化 | 结果 |
|---|---|---|
| point / complete-empty / partial-empty | 原样 / slots=[] / slots=[] 且 coverage=partial | 接受，后两者状态不同 |
| overlap / left-edge | D 03:50–04:10，localStartDate=D / D 04:00 点，localStartDate=D | 接受 |
| wrong-date / duplicate / wrong-local | date 改为次日 / 复制同键记录 / localStartDate 改为 D 但保留次日时间 | 拒绝 |
| invalid-clock / right-edge / end-at-left | 25:00 / D+1 04:00 点 / D 03:50–04:00 | 拒绝 |
| reversed / too-many / extra-field | 结束早于开始 / 129 条不同键 / 顶层新增未知字段 | 拒绝 |

```python
# personal-core/tests/test_today_contract.py
import json, unittest
from pathlib import Path
from farm_core.today import validate

class Contract(unittest.TestCase):
    def test_shared(self):
        cases = json.loads((Path(__file__).parent/'fixtures/today/cases.json').read_text())
        self.assertEqual(len(cases), 14)
        self.assertEqual(len({x['name'] for x in cases}), 14)
        for x in cases:
            with self.subTest(case=x['name']):
                if x['accepted']:
                    self.assertEqual(validate(x['target'], x['body']), x['body'])
                else:
                    with self.assertRaises(ValueError):
                        validate(x['target'], x['body'])
```

```js
// inspirations-farm-app/tests/today-contract.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateToday} from '../src/lib/today-contract.ts';
const fixtures=JSON.parse(readFileSync(new URL('../../personal-core/tests/fixtures/today/cases.json',import.meta.url),'utf8'));
assert.equal(fixtures.length,14);
assert.equal(new Set(fixtures.map(x=>x.name)).size,14);
for(const row of fixtures) test(row.name,()=>{
  if(row.accepted) assert.deepEqual(validateToday(row.target,row.body),row.body);
  else assert.throws(()=>validateToday(row.target,row.body));
});
```

- [ ] `coretest 'test_today_contract.py'` 与 `webtest tests/today-contract.test.mjs` 先红。Python 最小实现如下。Web 按同一字段集实现 `validateToday(target:string, raw:unknown): TodayExtras`；时间须**先**检查规范日期、小时和分钟，再比较时间戳，不能仅依赖 JS 自动进位；用 `Date.UTC` 校验年月日回读，不能把带 `node:crypto` 的 `write-contract.ts` 引进客户端。返回新数组，不改变原输入。排序使用 ASCII 次序而非用户区域设置。

```python
# personal-core/farm_core/today.py
from datetime import date, datetime, timedelta, timezone
import re
TZ = timezone(timedelta(hours=8))

def require(ok):
    if not ok:
        raise ValueError('invalid_today')

def day_of(text):
    require(isinstance(text, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', text))
    parsed = date.fromisoformat(text)
    require(2000 <= parsed.year <= 2099)
    return parsed

def moment(text):
    require(isinstance(text, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00\+08:00', text))
    return datetime.fromisoformat(text)

def identifier(value):
    return isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,64}', value)

def validate(target, body):
    d = day_of(target)
    lo = datetime(d.year, d.month, d.day, 4, tzinfo=TZ)
    hi = lo + timedelta(days=1)
    require(type(body) is dict and set(body) == {'date','revision','coverage','slots'})
    require(body['date'] == target and identifier(body['revision']))
    require(body['coverage'] in ('complete','partial'))
    rows = body['slots']
    require(type(rows) is list and len(rows) <= 128)
    seen = set()
    for row in rows:
        require(type(row) is dict and set(row) == {'ruleId','slotId','localStartDate','title','startsAt','endsAt'})
        require(identifier(row['ruleId']) and identifier(row['slotId']))
        title = row['title']
        require(isinstance(title,str) and 1 <= len(title) <= 120 and title == title.strip())
        require(not re.search(r'[\x00-\x1f\x7f-\x9f]', title))
        start = moment(row['startsAt'])
        require(row['localStartDate'] == start.date().isoformat())
        key = row['ruleId'],row['localStartDate'],row['slotId']
        require(key not in seen)
        seen.add(key)
        if row['endsAt'] is None:
            require(lo <= start < hi)
        else:
            end = moment(row['endsAt'])
            require(start < end < start + timedelta(days=1) and start < hi and end > lo)
    return dict(body, slots=sorted(rows, key=lambda x:(x['startsAt'],x['ruleId'],x['slotId'])))
```

```ts
// inspirations-farm-app/src/lib/today-contract.ts
export type Slot={ruleId:string;slotId:string;localStartDate:string;title:string;startsAt:string;endsAt:string|null};
export type TodayExtras={date:string;revision:string;coverage:'complete'|'partial';slots:Slot[]};
function valid(ok:unknown): asserts ok {
  if(!ok)throw new Error('invalid_today');
}
function fields(x:unknown, keys:string[]): asserts x is Record<string, unknown>{
  valid(x && typeof x==='object' && !Array.isArray(x) && Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k)));
}
function identifier(x:unknown): asserts x is string {
  valid(typeof x==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(x));
}
function moment(x:unknown):number {
  valid(typeof x==='string' && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:00\+08:00$/.test(x));
  const ms=Date.parse(x);
  valid(Number.isFinite(ms) && new Date(ms+8*3600000).toISOString().slice(0,19)===x.slice(0,19));
  return ms;
}
export function validateToday(target:string,body:unknown):TodayExtras {
  valid(/^20\d{2}-\d{2}-\d{2}$/.test(target));
  const lo=moment(target+'T04:00:00+08:00'),hi=lo+86400000;
  fields(body,['date','revision','coverage','slots']);
  valid(body.date===target && (body.coverage==='complete'||body.coverage==='partial'));
  identifier(body.revision);
  valid(Array.isArray(body.slots) && body.slots.length<=128);
  const seen=new Set<string>();
  const slots=body.slots.map((x:unknown):Slot=>{
    fields(x,['ruleId','slotId','localStartDate','title','startsAt','endsAt']);
    const {title,ruleId,slotId,startsAt,endsAt,localStartDate}=x;
    identifier(ruleId);identifier(slotId);
    valid(typeof title==='string'&&title.trim()===title&&title.length>0&&Array.from(title).length<=120);
    valid(!Array.from(title).some(c=>{const n=c.charCodeAt(0);return n<32||(n>=127&&n<=159)}));
    valid(typeof startsAt==='string'&&localStartDate===startsAt.slice(0,10));
    const start=moment(startsAt);
    const key=[ruleId,localStartDate,slotId].join(':');valid(!seen.has(key));seen.add(key);
    if(endsAt===null)valid(lo<=start && start<hi);
    else {valid(typeof endsAt==='string');const end=moment(endsAt);valid(start<end && end-start<86400000 && start<hi && end>lo)}
    return {ruleId,slotId,localStartDate,title,startsAt,endsAt};
  });
  const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
  slots.sort((a,b)=>cmp(a.startsAt,b.startsAt)||cmp(a.ruleId,b.ruleId)||cmp(a.slotId,b.slotId));
  return {date:target,revision:body.revision,coverage:body.coverage,slots};
}
```

- [ ] 复跑两套并补乱序不改变原对象、非法日历、00:00 与 04:00、同日两条同名不同键、无标题、非布尔形状误传、非法秒/偏移、超长与控制字符。主数据和 envelope 限制分层：128 KiB 在 K3 序列化与 K4 读取时均执行。

## K2｜只读就绪检查

**Files:** Core `tests/test_health.py`、`farm_core/health.py`。`readiness(root)` 返回 `(statusCode, body)`。显式维护命令才初始化；0b 不迁移、不卡在锁上、不返回内部异常。

- [ ] 先写测试并跑 `coretest 'test_health.py'`。再补锁争用：第二个连接执行 `BEGIN EXCLUSIVE`，调用 `readiness`，应在 1 秒内返回 503；释放后恢复。测试结束明确关闭两个连接。

```python
# personal-core/tests/test_health.py
import tempfile, unittest
from pathlib import Path
from farm_core.store import initialize, DB, VERSION
from farm_core.health import readiness

class Health(unittest.TestCase):
    def test_never_creates_or_repairs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            self.assertEqual(readiness(root)[0],503)
            self.assertEqual(list(root.iterdir()),[])
            initialize(root)
            file=root/DB
            before=file.read_bytes()
            self.assertEqual(readiness(root),(200,{'status':'ready','schema':VERSION}))
            self.assertEqual(file.read_bytes(),before)
            file.write_bytes(b'broken')
            self.assertEqual(readiness(root)[0],503)
            self.assertEqual(file.read_bytes(),b'broken')
```

```python
# personal-core/farm_core/health.py
import sqlite3
from contextlib import closing
from .store import connect, StoreError, VERSION

def readiness(root):
    try:
        with closing(connect(root, timeout=0.15)) as db:
            version=db.execute('PRAGMA user_version').fetchone()[0]
            if version != VERSION:
                raise StoreError('schema_not_ready')
        return 200, {'status':'ready','schema':version}
    except (StoreError,sqlite3.Error,OSError):
        return 503, {'status':'unavailable'}
```

- [ ] 复跑 `coretest 'test*.py'`。新增测试覆盖版本过新、外键不可用和目录无权限映射；验证 `ready` 不等于已有日程来源。未批准 19 §2 就停在这里。

## K3｜回环测试宿主和无状态服务

**Files:** Core `service/today_app.py`、`tests/test_today_service.py`、`tests/test_core_loopback.py`。创建 `make_app(root, authorize, read_day=None)`；`authorize(environ)` 是内部部署注入的服务身份验证器，返回 `None` 或已授范围集合，不能从请求自报范围推导。这里没有默认生产入口。`read_day(target)` 只拿日期，不拿网络请求或凭证。认证到期与轮换测试使用临时随机值，禁止写入仓库。

- [ ] 先测 `coretest 'test_today_service.py'`：以下测试须先因缺模块变红；再补请求方法不支持、重复参数、已过期身份、错误来源、超长输出和调用次数。网络回环试验须在授权本机环境，单元可使用 `wsgiref.util.setup_testing_defaults` 直接调用应用。

```python
# personal-core/tests/test_today_service.py
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from farm_core.store import initialize
from service.today_app import make_app

class Service(unittest.TestCase):
    def test_routes(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            calls=[]
            def read(day):
                calls.append(day)
                return dict(date=day,revision='s0',coverage='complete',slots=[])
            def call(path, scope=None, query='', source=read):
                status=[]
                app=make_app(root,lambda env:scope,source)
                env=dict(REQUEST_METHOD='GET',PATH_INFO=path,QUERY_STRING=query)
                body=b''.join(app(env,lambda s,h:status.append(int(s.split()[0]))))
                self.assertLessEqual(len(body),131072)
                return status[0]
            route='/v1/today/extras'
            arg='date=2026-12-24'
            self.assertEqual(call('/live'),200)
            self.assertEqual(call('/ready',{'maintenance'}),200)
            self.assertEqual(call(route,None,arg),401)
            self.assertEqual(call(route,{'maintenance'},arg),403)
            self.assertEqual(call(route,{'today.read'},arg+'&'+arg),400)
            self.assertEqual(call(route,{'today.read'},arg,None),503)
            self.assertEqual(calls,[])
            self.assertEqual(call(route,{'today.read'},arg),200)
            self.assertEqual(calls,['2026-12-24'])
```

```python
# personal-core/service/today_app.py
import json
from http import HTTPStatus
from urllib.parse import parse_qsl
from farm_core.health import readiness
from farm_core.today import day_of, validate

def make_app(root, authorize, read_day=None):
    def app(env, start_response):
        def reply(code, data):
            raw=json.dumps(data, ensure_ascii=False, separators=(',',':')).encode()
            if len(raw)>131072:
                code,raw=503,b'{"error":"unavailable"}'
            start_response(str(code)+' '+HTTPStatus(code).phrase,[
                ('Content-Type','application/json; charset=utf-8'),
                ('Cache-Control','private, no-store'),('Content-Length',str(len(raw)))])
            return [raw]
        method,path=env['REQUEST_METHOD'],env['PATH_INFO']
        if method!='GET': return reply(405,{'error':'method'})
        if path=='/live': return reply(200,{'status':'alive'})
        if path not in ('/ready','/v1/today/extras'): return reply(404,{'error':'route'})
        try:
            scopes=authorize(env)
        except Exception:
            return reply(503,{'error':'unavailable'})
        if scopes is None: return reply(401,{'error':'identity'})
        expected='maintenance' if path=='/ready' else 'today.read'
        if expected not in scopes: return reply(403,{'error':'scope'})
        if path=='/ready': return reply(*readiness(root))
        try:
            pairs=parse_qsl(env.get('QUERY_STRING',''),keep_blank_values=True,
                            strict_parsing=True,max_num_fields=1)
            if len(pairs)!=1 or pairs[0][0]!='date': raise ValueError()
            target=pairs[0][1]
            day_of(target)
        except ValueError:
            return reply(400,{'error':'date'})
        if read_day is None or readiness(root)[0]!=200:
            return reply(503,{'error':'unavailable'})
        try:
            payload=validate(target,read_day(target))
            json.dumps(payload,ensure_ascii=False).encode()
        except Exception:
            return reply(503,{'error':'unavailable'})
        return reply(200,payload)
    return app
```

- [ ] 用测试辅助 `make_server('127.0.0.1',0,app,handler_class=QuietHandler)`，`QuietHandler` 继承 `WSGIRequestHandler` 禁止记录请求行；线程 `serve_forever()`，客户端附临时身份、显式超时；`finally` 停止并 join，断言零活线程。禁止把测试身份映射导入产品。确认拒绝和未就绪均零业务查询；验证一次真实本地 HTTP 往返后再进入 K4。

以下是回环检查的最小起点。它只验证服务端口在测试期间可用，身份由测试注入；无真实服务凭据，且不把回环临时令牌作为生产方案。

```python
# personal-core/tests/test_core_loopback.py
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from http.client import HTTPConnection
from wsgiref.simple_server import make_server, WSGIRequestHandler
import unittest, json, secrets
from farm_core.store import initialize
from service.today_app import make_app

class QuietHandler(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        pass

class Loopback(unittest.TestCase):
    def test_once(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            initialize(root)
            token='Bearer '+secrets.token_urlsafe(32)
            def authorize(env):
                return {'today.read'} if env.get('HTTP_AUTHORIZATION')==token else None
            def read(day):
                return dict(date=day,revision='s0',coverage='partial',slots=[])
            app=make_app(root,authorize,read)
            with make_server('127.0.0.1',0,app,handler_class=QuietHandler) as server:
                worker=Thread(target=server.serve_forever,args=(0.02,),daemon=True)
                worker.start()
                try:
                    c=HTTPConnection('127.0.0.1',server.server_port,timeout=2)
                    try:
                        c.request('GET','/v1/today/extras?date=2026-12-24',headers={'Authorization':token})
                        response=c.getresponse()
                        self.assertEqual(response.status,200)
                        self.assertEqual(json.loads(response.read()),read('2026-12-24'))
                    finally:
                        c.close()
                finally:
                    server.shutdown()
                    worker.join(2)
                self.assertFalse(worker.is_alive())
```

## K4｜Web 适配与联调

**Files:** Web `src/lib/core-client.ts`、`src/app/api/today/extras/route.ts`、`tests/core-client.test.mjs`、`tests/today-extras-route.test.mjs`。K1 的校验模块必须是纯函数，不读取环境。不修改日记 loader、既有业务写层、客户端重试默认值或登录逻辑。

- [ ] `webtest tests/core-client.test.mjs tests/today-extras-route.test.mjs` 先红。接口 `readCoreToday(target, {request,signal,budgetMs?})`，其中 `request(target, signal)` 为仅服务端可见的测试注入适配器，生产未配置时不创建。用如下用例锁住“传输成功但日期不符”和超时。

```js
// inspirations-farm-app/tests/core-client.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {readCoreToday} from '../src/lib/core-client.ts';
const date='2026-12-24';
const load=request=>readCoreToday(date,{request,signal:new AbortController().signal,budgetMs:40});
test('wrong date and bad identity cannot become empty data',async()=>{
  for(const status of [200,401,403,503]) await assert.rejects(load(async()=>Response.json({
    date:'2026-12-25',revision:'s0',coverage:'complete',slots:[]},{status})));
});
test('one attempt and bounded wait even when transport ignores abort',async()=>{
  let calls=0;
  await assert.rejects(load(()=>{calls++;return new Promise(()=>{})}),/unavailable/);
  assert.equal(calls,1);
});
```

- [ ] `core-client.ts` 使用下列界面与逻辑；正文上限按解码前实际流字节数，不能只相信 `Content-Length`。适配器只访问获准的固定目标和 `/v1/today/extras`，参数经 `URLSearchParams({date:target})`，`redirect:'error'`、`cache:'no-store'`，只添加该服务的受控身份，禁止照抄 Web 请求头。K3 的合成读取可通过注入连接；缺少获批适配器时明确关停，不为通过测试设置全局默认实例。

```ts
// inspirations-farm-app/src/lib/core-client.ts
import {validateToday} from './today-contract';
type Options={request:(date:string,signal:AbortSignal)=>Promise<Response>;signal:AbortSignal;budgetMs?:number};
export async function readCoreToday(target:string, opts:Options){
  const controller=new AbortController();
  const stop=()=>controller.abort();
  const budget=Math.min(1500,opts.budgetMs??1500);
  const deadline=performance.now()+budget;
  const timer=setTimeout(stop,budget);
  const cancelled=new Promise<never>((_,reject)=>{
    controller.signal.addEventListener('abort',()=>reject(new Error('unavailable')),{once:true});
  });
  opts.signal.addEventListener('abort',stop,{once:true});
  const work=async()=>{
    const res=await opts.request(target,controller.signal);
    if(res.status!==200 || !res.body || controller.signal.aborted){
      void res.body?.cancel().catch(()=>{}); throw new Error('unavailable');
    }
    const reader=res.body.getReader(); const bytes=new Uint8Array(131072); let size=0;
    const cancelRead=()=>{void reader.cancel().catch(()=>{})};
    controller.signal.addEventListener('abort',cancelRead,{once:true});
    try{
      while(true){
        const {value,done}=await reader.read(); if(done) break;
        if(size+value.length>bytes.length){cancelRead();throw new Error('unavailable')}
        bytes.set(value,size);size+=value.length;
      }
      const value=validateToday(target,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size))));
      if(controller.signal.aborted || performance.now()>deadline)throw new Error('unavailable');
      return value;
    }finally{
      controller.signal.removeEventListener('abort',cancelRead);reader.releaseLock();
    }
  };
  try{
    if(opts.signal.aborted)throw new Error('unavailable');
    return await Promise.race([work(),cancelled]);
  }catch{throw new Error('unavailable')}
  finally{clearTimeout(timer);opts.signal.removeEventListener('abort',stop);}
}
```

- [ ] `GET` 路由第一步 `guardApi(request)`，拒绝时零 Core 调用。仅允许单一 `date`，用 `isValidCalendarDate` 加扩展年份范围。服务器开关未开→503 `EXTRAS_DISABLED`；缺只读身份或适配器→503 `EXTRAS_UNCONFIGURED`；调用失败、上游 401/403 及格式错误→503 `EXTRAS_UNAVAILABLE`，不得使 Web 退出登录。成功返回原验证形状，所有分支私有 `no-store`。把可注入处理器放在 `src/lib/today-extras-handler.ts`，路由文件只导出框架支持的 GET。`tests/today-extras-route.test.mjs` 用已有模拟 Web 身份测试方式覆盖：未登录、坏日期、开关关闭、上游拒绝、错误日期、超限、慢流、取消、完整与部分空集；每个用例核对出站次数和响应体。
- [ ] 在隔离测试进程把 K3 回环读取注入同一 Web handler，合成响应中放一项跨日区间，核对真实字节和取消；产品路由不接测试源。0b 无首页挂载，旧 A1a 断言 extras=0 不删。按 [11 §5](11-product-roadmap.md) 跑本地质量门并记录。K1–K4 都通过才提交独立阶段报告；K5、A1c 持久规则、远程部署、手机联通未验必须列 `not-run`。

## 退出与回退

报告存于本目录按真实日期命名，分列 Python、Web 和回环证据，记录新进程退出和库无变更；不记录身份值或正文。关闭开关、断开适配器即可回退，不删数据库、账号、日记或回执。禁用图标和 UI 需由 A1c 处理，0b 不添加页面入口。
