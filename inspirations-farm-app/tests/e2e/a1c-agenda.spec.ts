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

async function allWeekdays(page: import("@playwright/test").Page) {
  for (const d of "一二三四五六日") await page.getByRole("button", { name: "周" + d, exact: true }).click();
}

test.beforeEach(async ({ page }) => { await localLogin(page); });

test("A1c enabled: portal editor, two rules, preview invalidation and management", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "添加安排" }).click();
  const name = page.getByPlaceholder("例如：课程日");
  await expect(name).toBeVisible();
  expect(await name.evaluate((el) => Boolean(el.closest("[inert]")))).toBe(false);
  await name.fill("第一条");
  await page.getByPlaceholder("节点标题").fill("节点一");
  await allWeekdays(page);
  await page.getByRole("button", { name: "预览 7 天" }).click();
  const confirm = page.getByRole("button", { name: "确认保存" });
  await expect(confirm).toBeVisible();
  await page.getByPlaceholder("节点标题").fill("节点一改");
  await expect(confirm).toHaveCount(0);
  await page.getByRole("button", { name: "预览 7 天" }).click();
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect(page.getByText("固定安排已保存")).toBeVisible();

  await page.getByRole("button", { name: "添加安排" }).click();
  await name.fill("第二条");
  await page.getByPlaceholder("节点标题").fill("节点二");
  await allWeekdays(page);
  await page.getByRole("button", { name: "预览 7 天" }).click();
  await page.getByRole("button", { name: "确认保存" }).click();
  await expect(page.getByText("固定安排已保存").last()).toBeVisible();

  await page.getByRole("button", { name: "管理安排" }).click();
  await expect(page.getByText(/第一条 · 启用/)).toBeVisible();
  await expect(page.getByText(/第二条 · 启用/)).toBeVisible();
  await page.getByRole("button", { name: "关闭固定安排编辑" }).click();
});

test("A1c enabled: single-day override, cancel, restore, disable and missing diary", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "添加安排" }).click();
  await page.getByPlaceholder("例如：课程日").fill("晚间规则");
  await page.getByPlaceholder("节点标题").fill("晚间节点");
  await page.getByLabel("节点开始时间").last().fill("23:50");
  await allWeekdays(page);
  await page.getByRole("button", { name: "预览 7 天" }).click();
  await page.getByRole("button", { name: "确认保存" }).click();
  await expect(page.getByText("固定安排已保存").last()).toBeVisible();

  await page.getByRole("button", { name: "调整这一次" }).first().click();
  await page.getByLabel("调整后标题").fill("调整后的节点");
  await page.getByRole("button", { name: "保存这一次调整" }).click();
  await expect(page.getByText("调整后的节点").first()).toBeVisible();
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: "取消这一次" }).first().click();
  await expect(page.getByText("已取消这一次")).toBeVisible();
  await page.getByRole("button", { name: "恢复这一次" }).first().click();
  await expect(page.getByText("已恢复这一次")).toBeVisible();

  await page.getByRole("button", { name: "管理安排" }).click();
  await page.locator("li").filter({ hasText: "晚间规则" }).getByRole("button", { name: "停用" }).click();
  await page.getByRole("button", { name: "预览停用影响" }).click();
  await expect(page.getByText("停用后从", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "确认保存" }).click();
  await expect(page.getByText("固定安排已停用")).toBeVisible();

  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, exists: false }) }),
  );
  const operations: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/api/operations")) operations.push(r.url());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "固定安排" })).toBeVisible({ timeout: 5000 });
  await expect(page.getByText("今天还是一张白纸")).toBeVisible();
  await expect(page.getByRole("button", { name: "创建今日日程" })).toBeVisible();
  expect(operations).toEqual([]);
});

test("A1c enabled: lost write response stays verifiable across routes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "添加安排" }).click();
  await page.getByPlaceholder("例如：课程日").fill("丢回执规则");
  await page.getByPlaceholder("节点标题").fill("丢回执节点");
  await page.getByLabel("节点开始时间").last().fill("23:50");
  await allWeekdays(page);
  await page.getByRole("button", { name: "预览 7 天" }).click();
  await page.getByRole("button", { name: "确认保存" }).click();
  await expect(page.getByText("固定安排已保存").last()).toBeVisible();
  await page.waitForLoadState("networkidle");

  await page.route("**/api/schedule-rules/**/exceptions", async (route) => {
    if (route.request().method() === "POST") {
      await route.fetch();
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "取消这一次" }).first().click();
  await expect(page.getByText("结果待确认").first()).toBeVisible({ timeout: 5000 });
  await page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name: "灵感池" }).click();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: "核对结果" }).first()).toBeVisible({ timeout: 3000 });
  await page.getByRole("button", { name: "核对结果" }).first().click();
  await expect(page.getByText("固定安排变更已确认")).toBeVisible({ timeout: 5000 });
});
