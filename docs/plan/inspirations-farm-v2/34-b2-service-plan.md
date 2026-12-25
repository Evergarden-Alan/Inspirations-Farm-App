# 34｜B2b/B2e · 个人命令与服务 Implementation Plan

> **For agentic workers:** 按 executing-plans 逐项执行；未批准的部分停在接口测试。

**Goal:** 保持同一研究的收藏共享、不同版本笔记隔离；提供可回环验证的读写服务。

**Architecture:** 读快照和写回执独立；Web 同源代理只向私有 Core 转发验证后的具体资源。

**Tech Stack:** Python 3.11+、SQLite、WSGI、Next App Router、TypeScript、Node Test。

**Spec:** [31 §2/4](31-b2-design.md) 是严格合同；路径前缀与红绿灯方法见 [32 §2](32-b2-roadmap.md)。

## Global Constraints

只用 [33](33-b2-ingest-plan.md) 生成的临时 v5。共享 fixture 在 `personal-core/tests/fixtures/research/contract.json`，Web 仅测试端通过 `new URL('../../personal-core/tests/fixtures/research/contract.json', import.meta.url)` 从 `Web/tests/*.test.mjs` 读取；不把演示数据打进运行时。时间固定、令牌虚构；不启用生产口。

## B2 · 命令外壳与配置对象（R04/R08）

- [ ] `Core/tests/test_research_commands.py` 先写测试；`coretest test_research_commands.py`。新建 `Core/research/{commands,preferences}.py`。`parse_command(data)` 校验 31 JSON，`apply(db,cmd,now)` 要求 `db.in_transaction`。`target` 从 action 和 ID 构造并校验，不接受表名/路径。`request_digest` 由 Core 对校验后完整请求 `json.dumps(...,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)` 的 UTF-8 计算 SHA-256；不接客户端摘要。
- [ ] 用 `replacePreferences/createObject/renameObject` 建立通路；缺配置 revision=0。重复成功命令即使当前 rev 已更新仍返旧结果，operationId 换 body 报冲突；同个预期 rev 两个不同操作仅首个成功。测试布尔值冒充 int、额外键、重复标签、非法 UUID、非法目标、未知动作。对结果只保存回执字段。核心控制流（`mutate` 为下步领域函数）：

```python
row = db.execute('SELECT digest,result_json FROM rs_receipt WHERE operation_id=?',
                 (cmd['operationId'],)).fetchone()
if row:
    if row[0] != digest: raise ValueError('operation_conflict')
    return json.loads(row[1])
if current_rev(db,cmd['target']) != cmd['expectedRevision']:
    raise ValueError('revision_conflict')
rev = cmd['expectedRevision'] + 1
mutate(db,cmd,rev,now)
receipt = dict(operationId=cmd['operationId'],target=cmd['target'],revision=rev,
               action=cmd['action'],appliedAt=now)
db.execute('INSERT INTO rs_receipt(operation_id,digest,target,rev,result_json,created) VALUES(?,?,?,?,?,?)',
           (cmd['operationId'],digest,cmd['target'],rev,json.dumps(receipt),now))
return receipt
```

## B3 · 双轨书签与关联（R06/R07/R11）

- [ ] `Core/tests/test_research_reading.py`、`Core/research/reading.py`；`coretest test_research_reading.py`。以两个版本、一个新闻、两个独立问题为种子。`reduce_reading(previous,action,payload)` 返回新值，不修改传入对象；`apply_work(db,cmd,rev,now)` 检查 vid 归属、kind、CAS、link 目标；SQL 参数化，不把 JSON 当成整行覆盖。`setMode` 只改库读法，`setStage` 不清空阶段文字，`checkpoint` 仅改指定槽；`setFlags` 同时校验两个布尔。`setLink` 同键插入或只删除该关联。
- [ ] 以下为断言顺序，测试 helper 每次使用新 operationId 及上次回执 rev。v1 精读 `checkpoint(3,'对照？')` → light → 轻读结束 → deep；v1 保留 stage=3、原文自报 false。v2 空白、收藏相同。`setStage(6)` 后未自报时 `setFinished(true)` 冲突且 rev 不变；自报后允许，系统 level 仍 abstract。结束后写步骤被拒，重新打开才可写。新闻拒绝 checkpoint，题录仅存本人判断。注入回执写失败验证库与笔记回滚。重复同命令、第二标签过期、旧 vid 误传各测一次，`coretest 'test_research_*.py'`。

## E1 · 纯读服务（R02/R09/R10）

- [ ] `Core/tests/test_research_reader.py`、`Core/research/{reader,paging}.py`。`coretest test_research_reader.py`。导出 `page(root,filters,now,cursor=None)`、`detail(root,wid,vid=None,iid=None,snapshot=None)`、`preferences(root)`、`objects(root,cursor=None)`、`receipt(root,operation_id)`。读取用 `closing(connect(root))`、BEGIN、finally ROLLBACK。`latest` 来自最近检查而非最近有数据批次；lastUsable 与之独立。仅 brief 按 `pos,wid`；active 按 `updated DESC,vid` 可显示同一 work 多版本，不挪旧书签；其他视图每 work 一条并标关联版本入口，按稳定 ID 排序。
- [ ] 测空库、跨天晚到、部分、来源失效覆盖旧卡、旧版详情、关联筛选、30+1 分页。先读取第一页，再写偏好或批注，旧 cursor 抛 snapshot_changed；不同筛选复用 cursor 也拒绝。将初始 fixture 预期响应手写进共享 JSON，不能从实现输出动态更新金标。读取前后 `inventory(db,5)` 一致。

## E2 · WSGI 路由（R08/R09）

- [ ] 新建 `Core/service/research_app.py`、`Core/tests/test_research_service.py`。参照 `service/feed_app.py` 的 WSGI 形状，不调用岗位的 filters。`make_research_app(root,authorize,clock)` 严格匹配 31 路由，按动作授权，拒绝未知字段、重复 query、缺失/异常 Content-Length、过大或非 UTF-8 请求，固定 JSON 错误与 no-store。`POST` 唯一入口 `/v1/research/commands`，`with write(root)` 完成后才答 200。
- [ ] `coretest test_research_service.py`。直接注入 WSGI env 测 read/command/receipt 正反、岗位 scope 无效、意外异常 503 无正文。获准后新增 `Core/tests/test_research_loopback.py`，用 `wsgiref.simple_server.make_server('127.0.0.1',0,app)`，线程启动 finally.shutdown/server_close/join；真实 HTTP 测 200/400/403/409/413/503、同 ID 重放。`coretest test_research_loopback.py`。未跑真实回环不能写 E2 通过。

## E3 · Next 代理、运行时验证与跨语言真实回环（R08/R09/R12）

- [ ] 新建 `Web/tests/{research-contract,research-routes}.test.mjs` 和 `Web/src/lib/{research-contract,research-handler,research-client}.ts`；`webtest tests/research-contract.test.mjs tests/research-routes.test.mjs`。先按 31 做判别联合与运行时解析，枚举、字段、嵌套、ID、URL、大小、证据引用与响应目标全部验证；不允许 `as` 断言代替。共享 JSON 一次喂 Python/TS，错 vid、违法枚举和缺字段两方都要拒绝。
- [ ] 在 `Web/src/app/api/research/` 新建 `route.ts`、`works/[wid]/route.ts`、`preferences/route.ts`、`objects/route.ts`、`commands/route.ts`、`operations/[operationId]/route.ts`。`guardApi` 前置，POST 用 `{mutation:true}`，动态路由 await params。`handleResearch(req,target,deps)` 仅根据服务器已知 target 构造固定路径，不能转发任意路径或用户 headers。禁用、配置不足和未授权 0 Core 请求；响应 private/no-store，禁止重定向、设置超时并限制流读取，禁止写自动重试。示例：

```ts
import type { NextRequest } from 'next/server';
import { guardApi } from '@/lib/auth';
import { handleResearch, envDeps } from '@/lib/research-handler';
export async function POST(req: NextRequest) {
  const denied = guardApi(req, {mutation:true});
  if (denied) return denied;
  return handleResearch(req,{kind:'commands'},envDeps());
}
```

- [ ] 新增 `Core/tests/research_loopback_fixture.py`（仅运行入口、临时私有 v5，stdout 首行仅本机端口），`Web/tests/research-loopback.test.mjs`，用 node:child_process 管理 Python 子进程退出，挂真实 adapter 和处理器，不用请求拦截代替服务。测试读卡→checkpoint→故意丢一次返回→核对→复读→旧标签 409，关写保留核对；新端口模拟恢复后同 ID 幂等。未获回环批准时要求显式 skip 与 not-run，不能普通单测偷偷开端口。批准后执行 `B2_LOOPBACK=1 webtest tests/research-loopback.test.mjs` 并检查非跳过。全量按 32，未改导航即停。
