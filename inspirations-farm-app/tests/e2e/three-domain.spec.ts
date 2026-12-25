import { test, expect } from "@playwright/test";

const ORIGIN = "http://localhost:3130";
const UPSTASH = "http://127.0.0.1:3132";

async function localLogin(page: import("@playwright/test").Page) {
  await page.request.post(`${UPSTASH}/__reset`);
  const unlock = await page.request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
}

test.beforeEach(async ({ page }) => { await localLogin(page); });

test("three domains enabled: today prefetches nothing; jobs default; research switch isolates requests", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/(feed|research)/.test(r.url())) calls.push(new URL(r.url()).pathname);
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
  await page.goto("/discover");
  await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(calls.some((x) => x.includes("research"))).toBe(false);
  calls.length = 0;
  const sections = page.getByRole("navigation", { name: "探索分区" });
  await sections.getByRole("link", { name: "科研" }).click();
  await expect(page.getByRole("heading", { name: "林间科研简报" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(calls.some((x) => x.includes("/feed"))).toBe(false);
  await sections.getByRole("link", { name: "岗位" }).click();
  await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible();
});

test("three domains enabled: job pending survives switching to research", async ({ page }) => {
  await page.goto("/discover");
  await page.getByRole("group", { name: "视图" }).getByRole("button", { name: "全部", exact: true }).click();
  const title = "脑机接口研究助理";
  await page.locator(".farm-discover [data-item-id]").filter({ hasText: title }).first().locator("button").filter({ hasText: title }).first().click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.route(/\/api\/feed\/\d+\/state$/, async (r) => {
    const res = await r.fetch();
    expect(res.status()).toBe(200);
    await r.abort("failed");
  });
  await page.getByRole("region", { name: "公告详情" }).getByRole("button", { name: "收藏", exact: true }).click();
  await expect(page.getByText("变更结果待确认，请核对原操作；不会自动重试")).toBeVisible();
  await page.getByRole("navigation", { name: "探索分区" }).getByRole("link", { name: "科研" }).click();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: "核对结果" })).toBeVisible({ timeout: 2000 });
});
