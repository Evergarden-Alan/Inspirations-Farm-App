import { test, expect } from '@playwright/test';
import { login } from './research-fixture';

test.beforeEach(async ({page})=>{ await login(page); });

test('K1 三域同开：今日不预取；岗位默认，切科研再回岗位', async ({page})=>{
  const calls: string[] = [];
  page.on('request', r=>{if (/\/api\/(feed|research)/.test(r.url())) calls.push(new URL(r.url()).pathname);});
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  expect(calls).toEqual([]);
  await page.goto('/discover');
  await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible();
  await page.waitForLoadState('networkidle'); // let initial job auto-selection finish
  expect(calls.some(x=>x.includes('research'))).toBe(false);
  calls.length=0;
  const sections=page.getByRole('navigation',{name:'探索分区'});
  await sections.getByRole('link',{name:'科研'}).click();
  await expect(page.getByRole('heading',{name:'林间科研简报'})).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(calls.some(x=>x.includes('/feed'))).toBe(false);
  await sections.getByRole('link',{name:'岗位'}).click();
  await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible();
});

test('K2 固定安排弹层可编辑，预览后改动必须重预览', async ({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'添加安排'}).click();
  const name = page.getByPlaceholder('例如：课程日');
  await expect(name).toBeVisible();
  expect(await name.evaluate(el=>Boolean(el.closest('[inert]')))).toBe(false);
  await name.fill('第一次');
  const title=page.getByPlaceholder('节点标题');
  await title.fill('原节点');
  for (const d of '一二三四五六日') await page.getByRole('button',{name:'周'+d,exact:true}).click();
  await page.getByRole('button',{name:'预览 7 天'}).click();
  const confirm=page.getByRole('button',{name:'确认保存'});
  await expect(confirm).toBeVisible();
  if (await title.isEditable()) {
    await title.fill('预览后修改');
    expect(await confirm.isVisible() && await confirm.isEnabled()).toBe(false);
  }
});

test('K3 岗位写入后丢响应，切科研仍能核对或拦截切区', async ({page})=>{
  await page.goto('/discover');
  await page.getByRole('group',{name:'视图'}).getByRole('button',{name:'全部',exact:true}).click();
  const title='脑机接口研究助理';
  await page.locator('.farm-discover [data-item-id]').filter({hasText:title}).first().locator('button').filter({hasText:title}).first().click();
  await expect(page.getByRole('heading',{name:title})).toBeVisible();
  await page.route(/\/api\/feed\/\d+\/state$/, async r=>{
    const res=await r.fetch(); expect(res.status()).toBe(200); await r.abort('failed');
  });
  await page.getByRole('region',{name:'公告详情'}).getByRole('button',{name:'收藏',exact:true}).click();
  await expect(page.getByText('变更结果待确认，请核对原操作；不会自动重试')).toBeVisible();
  await page.getByRole('navigation',{name:'探索分区'}).getByRole('link',{name:'科研'}).click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button',{name:'核对结果'})).toBeVisible({timeout:2000});
});
