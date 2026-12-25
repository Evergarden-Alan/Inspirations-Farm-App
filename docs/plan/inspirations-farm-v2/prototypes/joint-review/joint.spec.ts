import { test, expect, type Page } from '@playwright/test';
import { login, openResearch, CORE, item, mockDailyEmpty } from './research-fixture';

const title = 'Working Memory and Proof Search';
const field = (p: Page) => p.getByLabel(/我的记录/);
const save = (p: Page) => p.getByRole('button', {name:'下次继续'});
const track = (p: Page, name: string) => p.getByRole('group', {name:'阅读方式'}).getByRole('button', {name});
const nav = (p: Page, name: string) => p.getByRole('navigation', {name:'工作区导航'}).getByRole('link',{name});
async function open(p: Page) {
  await item(p,title).getByRole('button',{name:title,exact:true}).click();
  await expect(p.getByRole('region',{name:'材料详情'}).locator('h1')).toHaveText(title);
}
async function study(p: Page) {
  await open(p);
  if (!await field(p).isVisible()) await track(p,'研究精读').click();
  await expect(field(p)).toBeVisible();
  await expect(save(p)).toBeEnabled();
}

test.beforeEach(async ({page}) => {
  await mockDailyEmpty(page);
  expect((await page.request.post(`${CORE}/__test/reset`)).ok()).toBe(true);
  await login(page);
  await openResearch(page);
});

test('J1 点击本期卡片带上列表快照', async ({page}) => {
  const req = page.waitForRequest(/\/api\/research\/works\//);
  await open(page);
  const url = new URL((await req).url());
  expect(url.searchParams.get('snapshot')).toMatch(/^[0-9a-f]{64}$/);
});

test('J2 临时查看另一读法不写入偏好', async ({page}) => {
  const writes: string[] = [];
  page.on('request', r => { if (r.url().endsWith('/research/commands')) writes.push(r.postDataJSON().action); });
  await open(page);
  const btn = track(page, await field(page).isVisible() ? '视野轻读' : '研究精读');
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed','true');
  expect(writes).toEqual([]);
});

test('J3 点击已关联不得发出缺 oid 的无效请求', async ({page}) => {
  const bad: string[] = [];
  page.on('response', r => {
    if (r.url().includes('/api/research?view=linked') && r.status() >= 400) bad.push(String(r.status()));
  });
  await page.getByRole('button',{name:'已关联',exact:true}).click();
  await page.waitForLoadState('networkidle');
  expect(bad).toEqual([]);
});

test('J4 离开科研再返回，未保存输入不静默消失', async ({page}) => {
  await study(page);
  await field(page).fill('未提交的研究判断');
  page.on('dialog', dialog => dialog.dismiss());
  await nav(page,'灵感池').click();
  await page.waitForLoadState('networkidle');
  if (page.url().includes('inspirations')) {
    await nav(page,'探索').click();
    await study(page);
  }
  await expect(field(page)).toHaveValue('未提交的研究判断',{timeout:2000});
});

test('J5 保存回执迟到，不清理提交之后的编辑', async ({page}) => {
  await study(page);
  await field(page).fill('句子一');
  let release!: () => void, commit!: () => void;
  const gate = new Promise<void>(r => release=r);
  const committed = new Promise<void>(r => commit=r);
  await page.route('**/api/research/commands', async r => {
    const res = await r.fetch();
    expect(res.status()).toBe(200);
    commit();
    await gate;
    await r.fulfill({response:res});
  });
  await save(page).click();
  await committed;
  const editable = await field(page).isEditable();
  try { if (editable) await field(page).fill('句子一和二'); } finally { release(); }
  await expect(page.getByText('已保存当前阶段')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(field(page)).toHaveValue(editable ? '句子一和二' : '句子一',{timeout:2000});
});

test('J6 明确 409 后可比较远端和本地，不等不存在的成功回执', async ({page,context}) => {
  await study(page);
  const b = await context.newPage();
  await b.goto(page.url());
  await expect(field(b)).toBeVisible();
  await field(b).fill('B的意见');
  await field(page).fill('A的意见');
  await save(page).click();
  await expect(page.getByText('已保存当前阶段')).toBeVisible();
  const res = b.waitForResponse(r => r.url().endsWith('/research/commands'));
  await save(b).click();
  expect((await res).status()).toBe(409);
  await expect(field(b)).toHaveValue('B的意见');
  await b.waitForLoadState('networkidle');
  const verify = b.getByRole('button',{name:'核对结果'});
  if (await verify.isVisible()) {
    const get = b.waitForResponse(/\/api\/research\/operations\//);
    await verify.click();
    console.log('receipt after conflict', (await get).status());
    await save(b).click();
    await expect(b.getByText('上一次修改仍在等待确认，请先核对结果')).toHaveCount(0,{timeout:500});
  }
  await expect(b.getByText('A的意见',{exact:false}).first()).toBeVisible();
});

test('J7 读失败后的旧列表不能继续写', async ({page}) => {
  await page.route('**/api/research?view=saved',r=>r.fulfill({status:503,json:{code:'RESEARCH_UNAVAILABLE'}}));
  await page.getByRole('group',{name:'科研视图'}).getByRole('button',{name:'收藏',exact:true}).click();
  await page.waitForLoadState('networkidle');
  const btn = page.getByRole('button',{name:/收藏「Working Memory and Proof Search」/});
  if (await btn.isVisible()) await expect(btn).toBeDisabled({timeout:1500});
  else await expect(page.getByRole('alert').first()).toBeVisible();
});
