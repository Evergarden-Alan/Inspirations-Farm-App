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

// Extra review: real navigation + concurrent notes, interrupted commands and editing.
async function otherSave(p: Page, url: string) {
  const other = await p.context().newPage();
  await other.goto(url);
  await field(other).fill('另一端新结论');
  await save(other).click();
  await expect(other.getByText('已保存当前阶段')).toBeVisible();
  await other.close();
}
const conflict = (p: Page) => p.getByText(/远端最新记录：另一端新结论/);
const commands = (p: Page) => p.waitForResponse(r => r.url().endsWith('/research/commands'));
test('N1 离开页面后同阶段远端已修改，回到草稿不能直接覆盖', async ({page}) => {
  await study(page);
  const url = page.url();
  await field(page).fill('原有本地草稿');
  await nav(page,'灵感池').click();
  await expect(page).toHaveURL(/inspirations/);
  await otherSave(page,url);
  await nav(page,'探索').click();
  await open(page);
  if (!await field(page).isVisible()) await track(page,'研究精读').click();
  await page.waitForLoadState('networkidle');
  await expect(field(page)).toHaveValue('原有本地草稿');
  const statuses: number[]=[];
  page.on('response',r=> {if(r.url().endsWith('/research/commands')) statuses.push(r.status());});
  if (!await conflict(page).isVisible() && await save(page).isEnabled()) await save(page).click();
  await page.waitForLoadState('networkidle');
  const check = await page.context().newPage();
  await check.goto(url);
  await expect(field(check)).toBeVisible();
  console.log('N1 POST',statuses,'fresh tab:',await field(check).inputValue());
  await expect(field(check)).toHaveValue('另一端新结论',{timeout:1200});
  await expect(conflict(page)).toBeVisible();
});

test('N2 首次请求未送达，查无回执；原号重放明确冲突后能解决', async ({page}) => {
  await study(page);
  await field(page).fill('原有本地草稿');
  await page.route('**/api/research/commands',r=>r.abort('failed'),{times:1});
  await save(page).click();
  const verify = page.getByRole('button',{name:'核对结果'});
  await expect(verify).toBeVisible();
  await otherSave(page,page.url());
  const get=page.waitForResponse(/\/api\/research\/operations\//);
  await verify.click();
  expect((await get).status()).toBe(404);
  page.once('dialog',d=>d.accept());
  const replay=commands(page);
  await page.getByRole('button',{name:'按原编号重放'}).click();
  const rejected=await replay;
  expect(rejected.status()).toBe(409);
  expect((await rejected.json()).code).toBe('REVISION_CONFLICT');
  await page.waitForLoadState('networkidle');
  await expect(field(page)).toHaveValue('原有本地草稿');
  if(await verify.isVisible() && await save(page).isEnabled()) await save(page).click();
  console.log('N2 unresolved after definitive rejection:',await verify.isVisible(), 'locked:',await page.getByText(/上一次修改仍在等待确认/).isVisible());
  await expect(verify).toHaveCount(0,{timeout:1200});
  await expect(conflict(page)).toBeVisible();
});

test('N3 保存后回执迟到，退回原文（含清空）也是新编辑', async ({page}) => {
  await study(page);
  const before=await field(page).inputValue();
  await field(page).fill('保存时的内容');
  let release!:()=>void,committed!:()=>void;
  const gate=new Promise<void>(r=>release=r), sent=new Promise<void>(r=>committed=r);
  await page.route('**/api/research/commands',async r=>{
    const res=await r.fetch(); expect(res.status()).toBe(200); committed(); await gate; await r.fulfill({response:res});
  });
  await save(page).click(); await sent;
  const editable=await field(page).isEditable();
  try {if(editable) await field(page).fill(before);} finally {release();}
  await expect(page.getByText('已保存当前阶段')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(field(page)).toHaveValue(editable?before:'保存时的内容',{timeout:1200});
});

test('N4 正常 409 后选择本地覆盖，重开可见', async ({page}) => {
  await study(page); await field(page).fill('选择本地');
  await otherSave(page,page.url());
  const first = commands(page); await save(page).click(); const rejected=await first;
  expect(rejected.status()).toBe(409);
  await expect(conflict(page)).toBeVisible();
  const retry=commands(page); await page.getByRole('button',{name:'用本地内容重新保存'}).click();
  const ok=await retry; expect(ok.status()).toBe(200);
  expect(ok.request().postDataJSON().operationId).not.toBe(rejected.request().postDataJSON().operationId);
  const check=await page.context().newPage(); await check.goto(page.url());
  await expect(field(check)).toHaveValue('选择本地');
});
