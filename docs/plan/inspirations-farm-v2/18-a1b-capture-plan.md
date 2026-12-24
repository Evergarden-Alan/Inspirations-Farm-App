# A1b｜全局文字捕获与未决操作连续性 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline after approval. Steps use checkbox (`- [ ]`) syntax. Only explicitly approved work is in scope.

**Goal:** 「记一笔」默认原日期杂记，可改为独立灵感；同一意图在当前工作区只发送一次，断连、切日或换页面仍能按原 ID 核对。

**Architecture:** 在持续挂载的工作区布局持有一个客户端注册表及共享捕获控制器；同一表单意图从编辑、提交到核对复用同一记录。Web 只调用已有只读日记和 S2 操作接口。先修复 [独立复核 N1/N2](2026-12-24-f123-independent-review.md)，再扩入口。

**Tech Stack:** 仓库现有 Next.js / React / TypeScript、Node test、Playwright。路径相对 `inspirations-farm-app/`。不用新增状态管理包。

**Spec:** [12 §5–8](12-a1-today-design.md)、[13 D](13-a1-visual-review.md)、[17 A1a](17-a1a-today-plan.md)、[F3 原契约](2026-12-24-f2-f3-implementation-plan.md)。基于 `0c75f90`，A1a 合并后复核接口再执行。**B0–B3 是 A1b 内部步骤，非岗位信息流 B1 系列。**

## Global Constraints

- 仅规划，未授权产品实现。首选 A1a 验收后再做本包；若先批准单独修复 N1/N2，只执行 B0/B1，不并行编辑 A1a 的工作区布局。先对照当前 `AGENTS.md`、本地框架指南、`CLAUDE.md`、`progress.txt`、`lessons.md` 和 Git 基线；未获授权不提交、不推送、不改远端或清理测试仓库。
- 仅使用合成数据、模拟时钟与拦截响应。原 `playwright.config.ts` 使用外部隔离仓库，须单独授权和正确测试开关，不能用生产配置替代。所有步骤先测失败、再最小实现、再复跑；保留原有 F1/F2/F3 断言，加入用户可观察的行为断言。
- 不建新的 API、长期存储、私有缓存、模型调用或媒体服务；原有图片附加入口保留。O1、M1、Core 和 F4 另批。整页刷新、关闭、跨设备不承诺恢复；本包保证同一工作区会话内的普通路由切换。不能把 `farm_draft:` 的旧草稿机制等同于持久回执。

## B0｜N1：把未决操作从组件移到工作区

**Files:** `src/lib/{pending-operation-registry,use-pending-operations}.ts`、新增 `src/components/app-shell/pending-provider.tsx`，改 `src/components/app-shell/workspace-shell.tsx`、`src/components/pending-operation-notice.tsx` 及三个现有消费者；测试 `tests/pending-operations.test.mjs`、`tests/e2e/f3-pending-capture.spec.ts`。**接口**：保留 `acquire/markPending/release/clear/isReserved`，新增 `subscribe`、稳定不可变 `getSnapshot`，区分 `sending` 与 `pending`，所有订阅者即时看到活动锁。

- [x] 在 F3 E2E 现有 `login`、`logicalDate`、`dailyNotesPayload` 辅助函数下加此回归。移动端用 `<Link>` 在同一文档内跳转，不用 `page.goto` 模拟返回。第一遍在 `0c75f90` 上应丢失提示或允许重复提交。

```ts
test('N1 同文档离开再返回，保留原意图和锁', async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  const day=logicalDate(new Date());
  await page.clock.install({time:new Date(`${day}T10:00:00+08:00`)});
  await login(page.request);
  const ids:string[]=[];
  await page.route(/\/api\/daily\?date=/, r=>r.fulfill({json:dailyNotesPayload(day,[])}));
  await page.route(/\/api\/operations$/,r=>{
    const {operationId}=r.request().postDataJSON(); ids.push(operationId);
    return r.fulfill({status:409,json:{ok:false,state:'pending_verification',operationId}});
  });
  await page.goto('/jottings');
  await page.evaluate(()=>{document.documentElement.dataset.sameDoc='yes'});
  const draft=page.getByPlaceholder(/记一笔杂记/);
  await expect(draft).toBeEnabled(); await draft.fill('原文 A'); await draft.press('Enter');
  await expect.poll(()=>ids.length).toBe(1);
  await expect(draft).toBeDisabled();
  const nav=page.getByRole('navigation',{name:'主导航'});
  await nav.getByRole('link',{name:'今日'}).click(); await page.waitForURL('**/');
  await nav.getByRole('link',{name:'杂记'}).click(); await page.waitForURL('**/jottings');
  await expect(page.locator('html')).toHaveAttribute('data-same-doc','yes');
  await expect(page.locator(`[data-operation-id="${ids[0]}"]`)).toHaveCount(1);
  await expect(draft).toHaveValue('原文 A'); await expect(draft).toBeDisabled();
  await draft.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
  expect(ids).toHaveLength(1);
});
```

- [x] 在 `tests/pending-operations.test.mjs` 原有 import 后加入共享订阅约束，先红再绿。组件卸载只取消订阅，不清除记录。注册表按工作区创建，禁止模块级服务器单例。不要把不同浏览器会话的文字保留在同一个进程对象里。

```js
test('reservation is visible immediately and outlives the initiating subscriber',()=>{
  const store=new PendingOperationRegistry(); let updates=0;
  const detach=store.subscribe(()=>updates++);
  const input={intentKey:'addNote:2026-12-24',kind:'addNote',targetDate:'2026-12-24',draft:'A'};
  const intent=store.acquire(input); assert.ok(intent);
  assert.equal(store.getSnapshot()[0].phase,'sending'); assert.ok(updates>0);
  detach(); store.markPending(intent); store.release(intent);
  assert.equal(store.getSnapshot()[0].phase,'pending'); assert.equal(store.acquire(input),null);
  store.clear(intent.operationId); assert.equal(store.isReserved(input.intentKey),false);
});
```

- [x] `PendingProvider` 在 `LogicalDayProvider` 内覆盖页面、导航和捕获；`usePendingOperations` 改为从该 provider 获取同一 registry，客户端订阅 `useSyncExternalStore`，快照在没有状态变化时保持引用相等。同步保留原子 `acquire`，只允许原操作 ID 改写或释放对应锁。`markPending` 不得复活已被核对清理的旧回调。未完成的网络请求由工作区层结算，不依赖已卸载页面的局部 state。保留 `list()` 面向待核对列表的旧语义或明确迁移其所有调用者。
- [ ] 每条操作只渲染一个可见核对入口；不能把所有 pending 无筛选地放到每个页面的处理器。根据 `kind`、`intentKey` 与目标路由分派核对，未在原页时可跳转回原入口。覆盖页面卸载早于响应、同日快速入口与杂记页共用 `addNote:<date>`、灵感追加草稿按卡片隔离、上传锚点、跨日、确认后仍然保留另一天新草稿。`DailyDashboard` 目前有自己的原日核对和专注清理，不直接抹掉；若未迁移，明确本包的共享范围为捕获/杂记/灵感，日程专注原流程必须回归通过。

## B1｜N2：写入前必须有明确信息

**Files:** 新建 `src/lib/capture-target.ts`、`tests/capture-target.test.mjs`；修改 `src/features/jottings/jottings-card.tsx`，必要时改 `src/lib/dashboard-loader.ts` 与 `src/app/(workspace)/jottings/page.tsx` 以传递原日状态。复用 `day-snapshot.ts`，无额外写接口。

- [x] 先写红灯测试，要求日期一致的已确认 `missing` 只允许 `addNote` 无版本；`ready` 才有附图资格。接口输入来自 `responseToDaySnapshot` / F1 快照，不接收未验证的业务响应。

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {captureTarget} from '../src/lib/capture-target.ts';
const d='2026-12-24';
const snap={status:'ready',date:d,path:`Journal/Daily/${d}.md`,sha:'a'.repeat(40),content:'',tasks:[]};
test('notes require a proven snapshot, not merely a missing sha',()=>{
  for(const status of ['loading','error']) assert.equal(captureTarget({...snap,status},d,'addNote'),null);
  assert.equal(captureTarget(snap,'2026-12-25','addNote'),null);
  assert.equal(captureTarget({...snap,path:'different'},d,'addNote'),null);
  assert.equal(captureTarget({...snap,sha:''},d,'addNote'),null);
  assert.equal(captureTarget({date:d,status:'missing'},d,'attachImage'),null);
  assert.deepEqual(captureTarget({date:d,status:'missing'},d,'addNote'),{targetDate:d,baseRevision:null});
  assert.deepEqual(captureTarget(snap,d,'attachImage'),{targetDate:d,baseRevision:snap.sha});
});
```

- [x] 先跑 `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs --test tests/capture-target.test.mjs tests/pending-operations.test.mjs`。新建以下纯函数，复跑。`isReadySnapshotFor` 不替代检查原 HTTP 状态，只有 `res.ok` 且合法结构才允许转换；错误/过期响应不可给 `missing`。

```ts
// src/lib/capture-target.ts
import {isReadySnapshotFor, type DaySnapshot} from './day-snapshot';
export function captureTarget(s: DaySnapshot, date: string, kind: 'addNote'|'attachImage') {
  if (s.date !== date) return null;
  if (s.status === 'missing' && kind === 'addNote') return {targetDate:date,baseRevision:null};
  if (!isReadySnapshotFor(s,date) || !/^[a-f0-9]{40}$/i.test(s.sha)) return null;
  return {targetDate:date,baseRevision:s.sha};
}
```

- [x] 用现有 F3 夹具拦截预读，先红再修。表单可编辑但保存动作必须守卫；若选择禁用整个输入，改为断言不可提交并提供不丢草稿的重试。再测 `ok:true` 但日期/路径不符、晚到的过期读取、明确缺失和恢复后的 `ready`。

```ts
test('N2 预读 503 不是 missing，按钮和回车零写入', async ({page})=>{
  await login(page.request);
  let writes=0;
  await page.route(/\/api\/operations$/,r=>{writes++;return r.fulfill({status:400,json:{ok:false}})});
  await page.route(/\/api\/daily\?date=/,r=>r.fulfill({status:503,json:{ok:false}}));
  await page.goto('/jottings');
  const draft=page.getByPlaceholder(/记一笔杂记/);
  await expect(page.getByRole('alert').filter({hasText:/读取失败/})).toBeVisible();
  await draft.fill('不要误写'); await draft.press('Enter');
  await expect(page.getByRole('button',{name:'保存杂记',exact:true})).toBeDisabled();
  await expect(page.locator('[data-operation-id]')).toHaveCount(0);
  expect(writes).toBe(0);
});
```

- [x] 实施：`fetchNotes` 不再用 `dailySha === null` 推断缺失；读失败可重试，期间不消费或清空草稿。读到有效事件/提交结果要先取消更旧 GET。按钮、Enter、图片选择和发请求之前用同一守卫；按钮给 `aria-label="保存杂记"`。选择文件时冻结原日期、SHA 和锚点；压缩结束后重新校验，日期或版本变了停止，不能套用新日。预读或压缩失败不发写操作、不新建 pending。按 `targetDate` 分隔预读与状态，独立灵感仍可记。两项验收前禁止接入全局杂记提交。

## B2｜共用文字控制器和 D 外观入口

**Files:** 新建 `src/features/capture/use-text-capture.ts`、`src/features/capture/capture-sheet.tsx`；修改 `src/components/app-shell/{capture-fab,workspace-shell}.tsx`、`src/features/jottings/jottings-card.tsx`、`src/features/inspirations/inspiration-feed.tsx`、`tests/e2e/f3-pending-capture.spec.ts`，新增 `tests/e2e/a1b-capture.spec.ts`。

- [x] 先按 13 原型写下列交互测试。在已有 `login` 的 F3 文件内做基线；独立 spec 时复用仓库既有登录夹具。不要在测试内打印原文或凭证。原 F3 快捷灵感用例改为**先切到灵感**，保留核对、重复点击和草稿断言。

```ts
test('全局捕获默认杂记，切换灵感不丢原文',async({page})=>{
  await login(page.request); await page.goto('/');
  await page.getByRole('button',{name:'记一笔',exact:true}).first().click();
  const sheet=page.getByRole('dialog',{name:'记一笔'});
  await expect(sheet.getByRole('button',{name:'杂记',exact:true})).toHaveAttribute('aria-pressed','true');
  const field=sheet.getByRole('textbox',{name:'记录内容'});
  await field.fill('合成想法'); await sheet.getByRole('button',{name:'灵感',exact:true}).click();
  await expect(field).toHaveValue('合成想法');
  await expect(sheet).toContainText('不加入日程');
});
```

- [x] 只渲染一个抽屉实例。宽屏页头、手机常驻触发点共用同一控制器和回焦目标，保持原三路由；`aria-modal`、对话框标题、输入标签、关闭、Escape、放弃确认和键盘焦点完整。默认杂记，保留输入切换目的地。只在灵感时显示优先级与标签。单行回车确认中文候选不能提交，抽屉正文普通 Enter 换行，Ctrl/Cmd+Enter 或保存按钮提交；杂记原页保留 Shift+Enter 换行习惯。
- [x] 提交时冻结 `{draftId, revision, raw, destination, targetDate, operationId}` 与可选标签版本；选择目的地、输入、切日只在编辑态可修改。`addNote` 使用 `{content: raw.trim()}` 与 B1 的原日版本，`createInspiration` 仅 `{content,priority,tags}`，不自动推入任务。先做现有长度/空内容/标签校验，按明确动作才申请 registry；同日杂记与全局记录共享活动锁，两个不同草稿不能互相清空。全局灵感和灵感页独立编辑器按具体草稿身份区分，不能仅凭正文相同合并用户意图。
- [x] 明确处理下表。编辑和提交目标与最新 `viewDate` 不一致时，保持原日标签并要求用户回到原日核对，不能在原日未核实时改写成今天。等待期间关抽屉不清掉意图；再次打开能找到原记录。

| 状态 | 可执行操作 | 禁止 |
|---|---|---|
| 未发出，读取或网络失败 | 保留草稿、复制、重新读取 | 标成已保存，或自动写入 |
| `sending` | 查看提交状态，允许收起 | 再发一个 POST |
| `pending_verification` 或已发出但断连 | `getOperationStatus(原 ID)`；非成功保留锁 | 换 ID、自动重试、把查不到解释为未提交 |
| `committed / duplicate` | 验证回执属于原 ID，仅清理关联的原版本草稿；无有效快照则重读原日或列表 | 以空 `result` 覆盖当前列表，清理其他日期或入口的草稿 |
| 提交已确认但回读失败 | 明示「已保存，刷新失败」，允许重读 | 再次提交原文 |
| 明确拒绝或版本冲突 | 释放本意图锁，保留草稿，重读后让本人再确认 | 混用其他版 SHA 或覆盖原文 |

## B3｜证据和停止条件

- [x] 跑应用目录 `npm test && npm run typecheck && npm run lint && npm run build && npm run test:recovery`。仅经授权的隔离仓库执行 `npm run test:e2e`；不得将受限环境下的 `not-run` 填作通过。记录 N1/N2 原始红灯、复验结果、请求数与目标日期；覆盖同页、同文档路由、切日、请求未结束就离开、图片、重复提交、有效确认后更新及重复回执。
- [x] V09.7/.9：390/360 和桌面，D 浅/暗、键盘、焦点、输入法、长文本、放大、底栏、安全区。副作用以请求断言为准，不能只看 toast。无鸿蒙真机就标 `not-run`。完整页面重开仅说明限制，不宣称 O1 或长期离线重放已通过。
- [x] 交付日期化记录与未验证清单。回退仅关闭新抽屉，保留 N1/N2 保护与原路由。不要自动启动 Core-0、改生产或推送。A1c 的规则、例外与真实固定时间轴需另行规划和验收。
