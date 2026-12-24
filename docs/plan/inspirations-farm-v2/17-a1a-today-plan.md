# A1a｜今日工作台、一个下一步与 D 外观 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline after approval. Steps use checkbox (`- [ ]`) syntax. Do not start A1b, Core or remote operations from this plan.

**Goal:** 打开 `/` 只看到今日真实日程的任务和可解释的下一步；不依赖后台或模型；定时或主动切换 D 外观不打断正在做的事。

**Architecture:** 使用 F1 `DaySnapshot` 和原始 Markdown，纯函数投影只派生显示，不复制任务数据库。读写共享日程范围，所有定位与提交继续使用 S2/F2 原文件的身份和版本。`DailyDashboard` 仍是唯一日程与专注协调器。

**Tech Stack:** 仓库已锁定的 Next.js / React / TypeScript、mdast、Node test、Playwright。项目相对目录 `inspirations-farm-app/`。不增加依赖。

**Spec:** [12 §2–8](12-a1-today-design.md)、[13 D 定案](13-a1-visual-review.md)、[本轮复核](2026-12-24-f123-independent-review.md)、[04 V05–09](04-acceptance.md)。起点 `0c75f90`，F1/F2 已独立抽验，方案待用户批准。N1/N2 是 A1b 入口门槛，不得在 A1a 开放新的记录写入口。

## Global Constraints

- 项目根核对 `git status -sb -uall`、`git log -1 --oneline`，阅读应用 `AGENTS.md`、`CLAUDE.md`、`progress.txt`、`lessons.md`、安装版本 `node_modules/next/dist/docs/app/guides/testing/playwright.md` 和对应 App Router 指南。基线变化先重核，不覆盖他人工作。
- 不动 `personal-core/`、Hermes、真实日记、Vercel、生产配置或凭证。只用合成样例；浏览器建议本机假服务。原 Playwright 配置必须显式授权并开启独立测试仓库，未获准不运行，不清理任何远端。提交/推送、分支和工作树另批。
- 不改 `parseTasks()` 的通用整文语义，不用筛选后的索引定位，不自动生成或顺延任务，不加 `/api/today/extras`、规则编辑器、推荐模型或暂存业务数据。保留 F1 的失败/待核对/恢复路径、原三路由和响应代次。移动端 A1a 先保留现有 FAB，A1b 再改成「记一笔」。原型中的时钟、示例、切方案控件和未接入的时间轴不进产品。
- 每项先写失败断言、记录预期失败原因，再实现、跑针对性回归。以下为任务接口和测试起点，非一键覆盖源码。命令除特别说明在应用目录执行。用同一 shell 定义：

```sh
unit() { node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs --test "$@"; }
```

## A0｜固定 F1/F2 基线，补旧日专注点击

**Files:** `tests/e2e/f1-cross-day.spec.ts`、`tests/daily-operations.test.mjs`，本步不改实现。

- [ ] 跑 `unit tests/day-snapshot.test.mjs tests/daily-operations.test.mjs tests/task-identity.test.mjs`。保留块引用/定义与联动归档断言。复用 F1「可直接丢弃」用例的隔离种子，页面加载完再注入原日 20 秒暂停会话，跨 04:00 切换，新增独立用例，不替换丢弃用例。点击而非 JS 强制触发。以下核心片段放在新用例中，拦截 `saveFocusSession` POST，返回合成成功回执，不能真正保存。

```ts
const saves: Array<{targetDate: string; payload: {sessionId: string; sessions: {additionalSeconds: number}[]}}> = [];
await page.route('**/api/operations', route => {
  const body = route.request().postDataJSON();
  expect(body.kind).toBe('saveFocusSession');
  saves.push(body);
  return route.fulfill({json:{ok:true,state:'committed',operationId:body.operationId,result:{}}});
});
const id = await page.evaluate(() => JSON.parse(localStorage.getItem('farm_focus_timer')!).sessionId);
await page.getByRole('button',{name:'继续原日期计时'}).click();
await expect(page.getByRole('dialog')).toBeVisible();
await page.getByRole('button',{name:'继续',exact:true}).click();
await page.clock.runFor(2500);
await page.getByRole('button',{name:'结束专注并保存'}).click();
await expect.poll(() => saves.length).toBe(1);
expect(saves[0].targetDate).toBe(today);
expect(saves[0].payload.sessionId).toBe(id);
expect(saves[0].payload.sessions[0].additionalSeconds).toBeGreaterThanOrEqual(22);
await expect.poll(() => page.evaluate(() => localStorage.getItem('farm_focus_timer'))).toBeNull();
```

- [ ] 验收：原用例与补测都保留，D+1 当前任务不被原日结果覆盖。此步为已通过行为的特征测试，不能为做红灯破坏旧逻辑。无浏览器授权时标记 `not-run`。

## A1｜以原文为准的章节与任务投影（R4）

**Files:** 新建 `src/lib/daily-sections.ts`、`src/features/daily/today-projection.ts`、`tests/today-projection.test.mjs`；按需在 `src/lib/markdown-utils.ts` 导出已有 `nodeText`。**接口：** `dailySections(content)` 返回 `schedule`、`recent` 各自的 `missing | ambiguous | ready` 与 `ready` 的零基半开行区间；`projectToday(content, tasks)` 返回 `{status, rows, leaves, doneCount, recentText}`。每个 row 含 `{task, originalIndex, locator}`；`leaves` 为 row 数组，`doneCount` 只算已完成叶子。

- [ ] 先写以下最小红灯，加上 `## 小标题`、伪标题、无末尾换行、根级分隔、CRLF、跨区父子与同名旧任务样例。运行 `unit tests/today-projection.test.mjs`。

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTasks, locateTask} from '../src/lib/markdown-utils.ts';
import {projectToday} from '../src/features/daily/today-projection.ts';
const md = ['# 近期计划','- [ ] 同名','','---','','# 当日日程','## 项目','- [ ] 同名',
  '\t- [x] 已做','\t- [ ] 继续','','---','','# 本日总结','## 今日杂记','- [ ] 同名'].join('\n');
test('区内投影不改变整文定位',()=>{
  const all=parseTasks(md), before=JSON.stringify(all), view=projectToday(md,all);
  assert.equal(view.status,'ready');
  assert.deepEqual(view.rows.map(x=>x.originalIndex),[1,2,3]);
  assert.deepEqual(view.leaves.map(x=>x.task.displayText),['已做','继续']);
  assert.equal(view.doneCount,1);
  assert.equal(locateTask(all,view.rows[0].locator)?.lineNumber,7);
  assert.equal(JSON.stringify(all),before);
});
test('只认唯一真实 H1',()=>{
  for(const [text,want] of [['```md\n# 当日日程\n```','missing'],['> # 当日日程','missing'],
      ['## 当日日程','missing'],[md+'\n# 当日日程','ambiguous']]){
    const view=projectToday(text,parseTasks(text));
    assert.equal(view.status,want); assert.deepEqual(view.rows,[]);
  }
});
```

- [ ] 实现时只枚举 `parseMarkdownAst(content).children` 的**根级且 depth=1** 真实标题，匹配文字精确值。正文起点用 `heading.position.end.line` 作为零基下一行；结束取下个根级 H1、thematicBreak 起始行减一或 `content.split('\n').length`。`findHeadingLine` 当前不限层级，不能直接拿第一个结果。近期缺失只影响摘要；摘要用纯文本只读，不能把 Markdown 变成第二套表单。
- [ ] 在完整快照上构造 `tasks.map((task,originalIndex)=>({task,originalIndex,locator:createTaskLocator(task,tasks)}))`，再按区间过滤。用区内 `parentId` 集合判定叶子。缺失父级、跨区父子、重复 ID、行与快照不一致标记 `unsafe`，只读提示，不猜归属；拒绝写操作时不影响查看其他可读正文。不得在 `computeParents` 中原地改整文任务。重跑上步和 `tests/markdown-utils-section.test.mjs`。

## A2｜读写边界一致；避免 UI 过滤后写错段落

**Files:** `src/lib/{daily-sections,markdown-utils,operation-definitions}.ts`，`tests/{task-operations,daily-operations,markdown-utils-section}.test.mjs`。尽量复用 `cascade.ts` 与 `focus-session.ts`；不要直接改通用整文函数的历史契约。

- [ ] 在已有测试的 `snap`、`base`、`plan` 辅助函数后追加多区同名样例，复现错误写入。`setTaskDone`、`deleteTask`、`addSubtask`、`saveFocusSession` 的目标必须属于当前日程且影响范围可证明；`addTask`、`pushIdeaToDaily` 不能把任务插在错误章节。复核已有未带标题的纯函数夹具，保留旧测试目的，不能用修改断言来掩盖兼容性变化。

```js
// tests/task-operations.test.mjs 内，复用原有辅助函数和 import
const scoped = '# 近期计划\n- [ ] 同名\n\n---\n\n# 当日日程\n- [ ] 同名\n\n---\n\n# 本日总结\n- [ ] 同名\n';
for (const index of [0,2]) test(`拒绝修改区外任务 ${index}`,()=>{
  const tasks=parseTasks(scoped);
  const request=base('setTaskDone',{task:createTaskLocator(tasks[index],tasks),done:true},
                     {baseRevision:gitBlobOid(scoped)});
  assert.throws(()=>plan('setTaskDone',snap(scoped),request), e=>e.code==='TASK_OUTSIDE_SCHEDULE');
});
```

- [ ] `unit tests/task-operations.test.mjs tests/daily-operations.test.mjs` 先红后绿。所有写先按原整文 locator 严格定位，再验证范围。结构歧义返回 `409 DAILY_SECTION_INVALID`，区外目标 `409 TASK_OUTSIDE_SCHEDULE`。缺失文件仍允许明确创建并用已验证模板；已存在但标题异常不可静默追加文末。保留已删除目标的合法 no-op 和原有版本冲突检查。不要改变 `addNote`、`attachImage` 等杂记入口的章节定义。`updateDaily` 不作 A1 的任何入口。
- [ ] 变更后核对日程前缀、后缀原文不变；新建插在第一子标题前的顶层区域，避免把普通任务错误归入某个子标题。无子标题按原末尾策略。读范围仍覆盖全部子标题。对已有 ID、legacy、同名、围栏、CRLF、父子级联、删除、旧日专注分别跑通过和拒绝路径。旧日计时目标不在日程时保留恢复记录并提示人工处理，不能丢弃或归到同名任务。

## A3｜确定性下一步与 D 外观

**Files:** 新建 `src/features/daily/{next-action.ts,next-action-card.tsx}`、`src/lib/theme-schedule.ts`、`tests/{next-action,theme-schedule}.test.mjs`；修改 `src/features/daily/daily-dashboard.tsx`、`src/lib/use-theme.ts`、`src/components/app-shell/theme-toggle.tsx`、`src/app/{layout.tsx,globals.css}`。

- [ ] 先测纯选择器与时段边界：`unit tests/next-action.test.mjs tests/theme-schedule.test.mjs`。选择器输入只接受已校验的当日叶子候选 `[{key,priority,lineNumber,done}]` 和排除键集合；返回排好序的新数组，不改原数组。主卡优先级与恢复逻辑由协调器决定。

```js
// tests/next-action.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {rankCandidates} from '../src/features/daily/next-action.ts';
test('优先级相同时按原文行号，排除已完成及暂缓',()=>{
  const items=['p2','p1','p1','p0','p0'].map((priority,i)=>({key:String(i),priority,lineNumber:5-i,done:i===4}));
  assert.deepEqual(rankCandidates(items,new Set(['3'])).map(x=>x.key),['2','1','0']);
  assert.equal(items[0].key,'0');
});
```

```js
// tests/theme-schedule.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {isDarkMinute} from '../src/lib/theme-schedule.ts';
test('本地 18:00 至 06:00 与同日区间均起含止不含',()=>{
  assert.deepEqual([1079,1080,1439,0,359,360].map(x=>isDarkMinute(x,1080,360)),[false,true,true,true,true,false]);
  assert.equal(isDarkMinute(600,600,660),true); assert.equal(isDarkMinute(660,600,660),false);
  assert.throws(()=>isDarkMinute(60,600,600));
});
```

- [ ] `rankCandidates` 过滤 `done` 与排除键后按 `priority`、`lineNumber` 排序，`p0` 最高。主卡优先已有专注/恢复和核对状态，旧日不推荐；无候选显示「暂无可推荐的日记任务」，不暗示日程已完整加载。无模型、不取 extras，不自行推断截止日期。`换一个` 轮转、`稍后` 只在内存暂缓 30 分钟或至当日结束，清单可撤销。稳定键使用日期+ID，旧任务用日期+sha+严格定位；组件重渲染或刷新数据不勾选、不新增。
- [ ] `isDarkMinute(now,start,end)` 校验三个整数 0–1439、起止不相等，返回 `start < end ? start <= now && now < end : now >= start || now < end`。偏好沿用 `theme`，时段独立 `farm:theme-hours:v1`（JSON `{start:1080,end:360}`），损坏回退默认。旧首屏内联逻辑与 Hook 同表测试；恢复前台、手动改选、跨标签与下一分钟重算，存储不可用保留内存值。只改变样式，不写业务状态、重挂计时器或改北京时间日期。
- [ ] 用 [13](13-a1-visual-review.md) 的 D 截图而非三套皮肤实现。`DailyDashboard` 在所有 Hook 调用顺序稳定的前提下派生投影，保留所有 loading/missing/error、恢复和未决提示。唯一主卡、近期只读折叠、叶子进度、紧凑任务树；不新增时间轴占位。不复制专注、任务菜单或 FAB。点击时按日期与版本重新验证 row，使用全量原下标/locator（`handleToggle(row.originalIndex)` 只在版本一致时可用）；绝不向现有 `handleToggle` 传视图序号。子树保护和专注目标也要同一边界。

## A4｜独立复验与交接

**Files:** 新增 `tests/e2e/a1a-today.spec.ts`，必要时维护 `tests/client-task-ui-contract.test.mjs`。先写期望失败用例再接 UI，合成 SSR 和浏览器响应须一致。保留原 D+1 503、旧日恢复和任务 ID 测试，不只断言源码包含某个词。

- [ ] V09.1：用 A1 样例，断言近期与总结不算今日；计数 1/2；点区内同名目标后检查请求 locator、原日期和 sha，模拟返回后重算；区外零变更。标题错误仍有错误与返回路径，不显示可写入口。
- [ ] V09.4/.5/.8：同优先级、完成最后一项、取消暂缓、旧日、失败切换、重新上线；开始专注不发 `setTaskDone`。断言 `/api/today/extras` 与模型请求均为零。V09.9 预检 360/390 和桌面，按 D-T1–T6 验证定时和主动切换。保留已有输入快捷键且中文候选确认不提交。
- [ ] 在应用目录跑 `npm test && npm run typecheck && npm run lint && npm run build && npm run test:recovery`；仓库根 `python3 -B -m unittest discover -s ops/hermes -v`。仅获授权隔离环境运行 `npm run test:e2e`，不得把缺凭证视为通过。交接时报告基线、失败再通过的证据、实际请求数、截图、`not-run` 与风险；新建日期化验收记录。回退展示须保留 F1–F3、块 ID 和未决操作，不退回旧写路径。不自动开始 A1b，不宣称完整 V09。
