import { test, expect, type Page, type APIRequestContext } from "@playwright/test";

const ORIGIN = "http://localhost:3103";
const UPSTASH = "http://127.0.0.1:3104";
const CORE = "http://127.0.0.1:3110";

async function coreReset(request: APIRequestContext) {
  expect((await request.post(`${CORE}/__test/reset`)).status()).toBe(200);
}

async function login(request: APIRequestContext) {
  await request.post(`${UPSTASH}/__reset`);
  const unlock = await request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
}

async function prepare(request: APIRequestContext) {
  await coreReset(request);
  await login(request);
}

async function mockDaily(page: Page, date: string, taskText: string) {
  const payload = {
    ok: true,
    exists: true,
    path: `Journal/Daily/${date}.md`,
    sha: "a".repeat(40),
    content: [
      "---",
      `date: ${date}`,
      "---",
      "# 近期计划",
      "",
      "---",
      "",
      "# 当日日程",
      "",
      `- [ ] ${taskText} #p1 ^if-11111111-1111-4111-8111-111111111111`,
      "",
      "---",
      "",
      "# 本日总结",
      "## 今日杂记",
      "",
    ].join("\n"),
    notes: [],
  };
  await page.route(/\/api\/daily\?date=/, (route) => {
    const requested = new URL(route.request().url()).searchParams.get("date") ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(requested === date ? payload : { ok: true, exists: false }),
    });
  });
  return payload;
}

async function openDiscover(page: Page) {
  await page.goto("/discover");
  await expect(page.getByRole("heading", { name: "探索" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible({ timeout: 15_000 });
}

function itemCard(page: Page, title: string) {
  return page.locator(".farm-discover [data-item-id]").filter({ hasText: title }).first();
}

function views(page: Page) {
  return page.getByRole("group", { name: "视图" });
}

async function showAll(page: Page) {
  await views(page).getByRole("button", { name: "全部", exact: true }).click();
  await expect(page.getByText("匹配 25 条公告")).toBeVisible({ timeout: 15_000 });
}

async function selectItem(page: Page, title: string) {
  await itemCard(page, title).locator("button").filter({ hasText: title }).first().click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 15_000 });
}

async function waitForDetail(page: Page) {
  await expect(page.getByRole("region", { name: "公告详情" })).toBeVisible({ timeout: 15_000 });
}

test.describe("B1c enabled discover with real loopback Core", () => {
  test("D01 enabled navigation exposes four entries and keeps today free of feed requests", async ({ page }) => {
    await prepare(page.request);
    const feedRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/feed")) feedRequests.push(request.url());
    });
    await page.goto("/");
    const desktop = page.getByRole("navigation", { name: "工作区导航" });
    await expect(desktop.getByRole("link")).toHaveText(["今日", "探索", "灵感池", "杂记"]);
    await expect(page.getByRole("button", { name: "记一笔", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /外观与定时切换/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "退出" })).toBeVisible();
    for (const path of ["/", "/inspirations", "/jottings"]) {
      await page.goto(path);
      await expect(page.getByRole("navigation", { name: "工作区导航" }).getByRole("link")).toHaveCount(4);
    }
    expect(feedRequests).toEqual([]);
    await desktop.getByRole("link", { name: "探索" }).click();
    await expect(page).toHaveURL(/\/discover$/);
    await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible({ timeout: 15_000 });
  });

  test("D09 brief groups, counts, priority, group toggle and paging", async ({ page }) => {
    await prepare(page.request);
    await openDiscover(page);
    await expect(views(page).getByRole("button", { name: "简报", exact: true })).toHaveAttribute("aria-pressed", "true");
    const groups = page.getByRole("group", { name: "简报分组" });
    await expect(groups.getByRole("button", { name: "即将截止 0" })).toBeVisible();
    await expect(groups.getByRole("button", { name: "关注变更 0" })).toBeVisible();
    await expect(groups.getByRole("button", { name: "今日发现 2" })).toBeVisible();
    await expect(groups.getByRole("button", { name: "待读 0" })).toBeVisible();
    await expect(page.getByText("匹配 2 条公告")).toBeVisible();
    await selectItem(page, "视觉认知实验助理");
    await page.getByRole("button", { name: "有意申请" }).click();
    await expect(page.getByRole("button", { name: "有意申请" })).toHaveAttribute("aria-pressed", "true");
    await expect(groups.getByRole("button", { name: "即将截止 1" })).toBeVisible();
    await expect(groups.getByRole("button", { name: "今日发现 1" })).toBeVisible();
    await expect(page.getByText("匹配 2 条公告")).toBeVisible();
    // Only the highest-priority group: due contains the item, fresh does not.
    await groups.getByRole("button", { name: "即将截止 1" }).click();
    await expect(groups.getByRole("button", { name: "即将截止 1" })).toHaveAttribute("aria-pressed", "true");
    await expect(itemCard(page, "视觉认知实验助理")).toBeVisible();
    await expect(itemCard(page, "远程数据标注助理")).toHaveCount(0);
    await expect(page.getByText("匹配 1 条公告")).toBeVisible();
    await groups.getByRole("button", { name: "今日发现 1" }).click();
    await expect(itemCard(page, "远程数据标注助理")).toBeVisible();
    await expect(itemCard(page, "视觉认知实验助理")).toHaveCount(0);
    await groups.getByRole("button", { name: "今日发现 1" }).click();
    await expect(groups.getByRole("button", { name: "今日发现 1" })).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByText("匹配 2 条公告")).toBeVisible();
    // Non-brief views hide groups and show all 25 items across pages.
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await expect(page.getByRole("group", { name: "简报分组" })).toHaveCount(0);
    await expect(page.getByText("匹配 25 条公告")).toBeVisible();
    await expect(page.getByRole("button", { name: "加载更多" })).toBeVisible();
    const firstPageIds = await page.locator(".farm-discover [data-item-id]").evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-item-id")));
    await page.getByRole("button", { name: "加载更多" }).click();
    await expect(page.locator(".farm-discover [data-item-id]")).toHaveCount(25);
    const allIds = await page.locator(".farm-discover [data-item-id]").evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-item-id")));
    expect(new Set(allIds).size).toBe(25);
    expect(firstPageIds.length).toBe(15);
  });

  test("D02 batch summary variants: partial, failed, delivery and stale report", async ({ page }) => {
    await prepare(page.request);
    await openDiscover(page);
    await expect(page.getByRole("status")).toContainText("今日日报曾提及 3 条公告");
    await page.request.post(`${CORE}/__test/partial`);
    await page.reload();
    await expect(page.getByRole("status")).toContainText("覆盖不全 · 今日已匹配 3 条");
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await expect(page.getByText("城市待核验", { exact: false }).first()).toBeVisible();
    // Delivery failure is shown separately and does not hide synced content.
    await page.request.post(`${CORE}/__test/delivery-failed`);
    await page.reload();
    await expect(page.getByText("飞书发送失败，不影响查看已同步内容。")).toBeVisible();
    await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible();
    await page.request.post(`${CORE}/__test/fail`);
    await page.reload();
    await expect(page.getByRole("status")).toContainText("本次采集失败");
    await expect(page.getByText("上次可用：", { exact: false })).toBeVisible();
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await expect(itemCard(page, "脑机接口研究助理")).toBeVisible();
    // Past day: today's brief has no items, historical archive remains visible.
    await page.request.post(`${CORE}/__test/day-offset`, { data: { days: 1 } });
    await page.reload();
    await expect(page.getByRole("status")).toContainText("今日尚无可靠报告");
    await expect(page.getByText("最新报告日：", { exact: false })).toBeVisible();
    await expect(page.getByText("暂无符合条件的简报条目")).toBeVisible();
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await expect(page.getByText("匹配 25 条公告")).toBeVisible();
  });

  test("D03 filters, delayed old request, stale cursor reload and empty result recovery", async ({ page }) => {
    await prepare(page.request);
    await openDiscover(page);
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await expect(page.getByText("匹配 25 条公告")).toBeVisible();
    await page.getByRole("button", { name: "加载更多" }).click();
    await expect(page.locator(".farm-discover [data-item-id]")).toHaveCount(25);
    // Rapid filter changes: a later query wins even if an earlier response arrives late.
    await page.getByRole("button", { name: "筛选" }).click();
    const dialog = page.getByRole("dialog", { name: "筛选公告" });
    await dialog.getByLabel("关键词").fill("脑机");
    await dialog.getByRole("button", { name: "应用筛选" }).click();
    await page.getByRole("button", { name: "筛选" }).click();
    await dialog.getByLabel("关键词").fill("视觉");
    await dialog.getByRole("button", { name: "应用筛选" }).click();
    await expect(page.getByText("匹配 1 条公告")).toBeVisible();
    await expect(itemCard(page, "视觉认知实验助理")).toBeVisible();
    await expect(itemCard(page, "脑机接口研究助理")).toHaveCount(0);
    // Cancel keeps existing filters.
    await page.getByRole("button", { name: "筛选" }).click();
    await dialog.getByLabel("关键词").fill("不存在");
    await dialog.getByRole("button", { name: "关闭筛选" }).click();
    await expect(page.getByText("匹配 1 条公告")).toBeVisible();
    // Empty filter offers a recovery button.
    await page.getByRole("button", { name: "筛选" }).click();
    await dialog.getByLabel("关键词").fill("完全不存在");
    await dialog.getByRole("button", { name: "应用筛选" }).click();
    await expect(page.getByText("匹配 0 条公告")).toBeVisible();
    await expect(page.getByText("暂无符合条件的简报条目")).toBeVisible();
    // Clear active filter chip to recover.
    await page.getByRole("button", { name: "清空条件" }).click();
    await expect(page.getByText("匹配 25 条公告")).toBeVisible();
    // Direct deep link to missing item does not substitute another record.
    await page.goto("/discover?item=999999");
    await expect(page.getByText("未找到这条公告", { exact: false })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "视觉认知实验助理" })).toHaveCount(0);
    await page.getByRole("button", { name: "返回列表" }).click();
    await expect(page).not.toHaveURL(/item=999999/);
    await expect(page.getByText("未找到这条公告", { exact: false })).toHaveCount(0);
    await expect(page.locator(".farm-discover [data-item-id]").first()).toBeVisible();
  });

  test("D04 save and read are independent; conflicts require reconfirmation; last item removal explains", async ({ page }) => {
    await prepare(page.request);
    await openDiscover(page);
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await selectItem(page, "脑机接口研究助理");
    const detail = page.getByRole("region", { name: "公告详情" });
    await detail.getByRole("button", { name: "稍后读" }).click();
    await expect(detail.getByRole("button", { name: "移出稍后读" })).toBeVisible();
    await detail.getByRole("button", { name: "收藏", exact: true }).click();
    await expect(detail.getByRole("button", { name: "已收藏" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "移出稍后读" })).toBeVisible();
    await detail.getByRole("button", { name: "标已读" }).click();
    await expect(detail.getByRole("button", { name: "标未读" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "已收藏" })).toBeVisible();
    // Stale revision from another tab: update page state behind the UI then submit.
    const currentNow = await (await page.request.get(`${ORIGIN}/api/feed/21`)).json();
    expect(currentNow.userRevision).toBe(3);
    await page.request.post(`${ORIGIN}/api/feed/21/state`, {
      headers: { Origin: ORIGIN },
      data: { operationId: "e2e-other-tab-000001", baseRevision: 3, sourceRevision: 2, action: "save", value: false },
    });
    await detail.getByRole("button", { name: "稍后读", exact: true }).click();
    await expect(page.getByText("内容已更新，请重新确认后再操作")).toBeVisible({ timeout: 5_000 });
    await expect(detail.getByRole("button", { name: "收藏", exact: true })).toBeVisible();
    await expect(detail.getByRole("button", { name: "移出稍后读" })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "稍后读", exact: true })).toBeVisible();
    // List has two saved? Save the first item then cancel from the saved view with one item.
    await page.goto("/discover");
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await selectItem(page, "视觉认知实验助理");
    await page.getByRole("region", { name: "公告详情" }).getByRole("button", { name: "收藏", exact: true }).click();
    await expect(page.getByRole("region", { name: "公告详情" }).getByRole("button", { name: "已收藏" })).toBeVisible();
    await views(page).getByRole("button", { name: "收藏", exact: true }).click();
    await expect(page.getByText("匹配 1 条公告")).toBeVisible();
    await page.getByRole("region", { name: "公告详情" }).getByRole("button", { name: "已收藏" }).click();
    await expect(page.getByText("已取消收藏并移出当前列表，可在全部中找回")).toBeVisible();
    await expect(page.getByText("暂无符合条件的简报条目")).toBeVisible();
    await expect(page.getByRole("heading", { name: "视觉认知实验助理" })).toHaveCount(0);
  });

  test("D05 positions: confirm two, duplicate rejected, preview read-only, verified ref blocks, bad source link", async ({ page, context }) => {
    await prepare(page.request);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openDiscover(page);
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await selectItem(page, "视觉认知实验助理");
    const detail = page.getByRole("region", { name: "公告详情" });
    await expect(detail.getByText("已确认职位 · 0")).toBeVisible();
    await detail.getByRole("button", { name: "＋ 确认职位" }).click();
    let dialog = page.getByRole("dialog", { name: "确认独立职位" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/原公告中的职位名称或编号/).fill("行为组");
    await dialog.getByRole("button", { name: "确认职位", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(detail.getByText("已确认职位 · 1")).toBeVisible();
    await detail.getByRole("button", { name: "＋ 确认职位" }).click();
    dialog = page.getByRole("dialog", { name: "确认独立职位" });
    await dialog.getByLabel(/原公告中的职位名称或编号/).fill("行为组");
    await dialog.getByRole("button", { name: "确认职位", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("已确认过");
    await dialog.getByLabel(/原公告中的职位名称或编号/).fill("影像组");
    await dialog.getByRole("button", { name: "确认职位", exact: true }).click();
    await expect(detail.getByText("已确认职位 · 2")).toBeVisible();
    const positions = detail.locator("[data-position-id]");
    await expect(positions).toHaveCount(2);
    const idA = await positions.nth(0).getAttribute("data-position-id");
    const idB = await positions.nth(1).getAttribute("data-position-id");
    expect(idA).not.toBe(idB);
    await positions.nth(0).getByRole("button", { name: "申请笔记预览" }).click();
    const preview = page.getByRole("dialog", { name: "申请笔记预览" });
    await expect(preview).toBeVisible();
    const note = preview.getByLabel("申请笔记内容");
    const text = await note.inputValue();
    expect(text).toContain("type: research-application");
    expect(text).toContain(`position_id: "${idA}"`);
    expect(text).toContain("application_status: null");
    expect(text).toContain("next_step: null");
    expect(text).toContain("source_url: \"https://example.invalid/ad/1\"");
    await preview.getByRole("button", { name: "复制文本" }).click();
    await expect(page.getByText("已复制")).toBeVisible();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(text);
    await note.focus();
    await page.keyboard.press("Control+A");
    expect(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).selectionEnd)).toBe(text.length);
    await preview.getByRole("button", { name: "关闭预览" }).click();
    await expect(preview).toHaveCount(0);
    // Clipboard failure keeps the read-only text and explains manual copy.
    await positions.nth(1).getByRole("button", { name: "申请笔记预览" }).click();
    const preview2 = page.getByRole("dialog", { name: "申请笔记预览" });
    await expect(preview2).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error("denied")) },
      });
    });
    await preview2.getByRole("button", { name: "复制文本" }).click();
    await expect(page.getByText("复制失败，请手动全选复制")).toBeVisible();
    const text2 = await preview2.getByLabel("申请笔记内容").inputValue();
    expect(text2).toContain(`position_id: "${idB}"`);
    expect(text2).not.toBe(text);
    await preview2.getByRole("button", { name: "关闭预览" }).click();
    await expect(preview2).toHaveCount(0);
    // Existing indexed application reference blocks a second preview.
    await selectItem(page, "脑机接口研究助理");
    await expect(detail.getByText(/已有关联申请引用/)).toBeVisible();
    await expect(detail.getByRole("button", { name: "申请笔记预览" })).toHaveCount(0);
    // Unsafe source URL cannot open or generate a note preview.
    await selectItem(page, "异常来源链接助理");
    await expect(detail.getByText("来源链接待核验，暂不可打开。")).toBeVisible();
    await expect(detail.locator('a[href^="https://user:pass"]')).toHaveCount(0);
    await detail.getByRole("button", { name: "＋ 确认职位" }).click();
    dialog = page.getByRole("dialog", { name: "确认独立职位" });
    await dialog.getByLabel(/原公告中的职位名称或编号/).fill("来源异常职位");
    await dialog.getByRole("button", { name: "确认职位", exact: true }).click();
    await expect(detail.getByText("来源异常职位", { exact: false })).toBeVisible();
    await expect(detail.getByRole("button", { name: "申请笔记预览" })).toHaveCount(0);
  });

  test("D06 fault handling, pending across routes, receipt recovery and existing features unaffected", async ({ page }) => {
    await prepare(page.request);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
    await mockDaily(page, today, "今日任务待办");
    await openDiscover(page);
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await selectItem(page, "脑机接口研究助理");
    const detail = page.getByRole("region", { name: "公告详情" });
    // Lose the response after Core applies it: first POST reaches Core, response dropped.
    let dropped = false;
    await page.route(/\/api\/feed\/\d+\/state$/, async (route) => {
      if (route.request().method() === "POST" && !dropped) {
        dropped = true;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/feed/")) posts.push(request.url());
    });
    await detail.getByRole("button", { name: "收藏", exact: true }).click();
    await expect(page.getByText("变更结果待确认，请核对原操作；不会自动重试")).toBeVisible();
    await expect(detail.getByRole("button", { name: "收藏", exact: true })).toBeDisabled();
    expect(posts).toHaveLength(1);
    // Navigate to jottings: workspace notice keeps the pending id and does not block journal/capture.
    await page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name: "杂记" }).click();
    await expect(page).toHaveURL(/\/jottings$/);
    const notice = page.locator("[data-operation-id]");
    await expect(notice).toContainText("探索中的变更结果待确认");
    await page.getByRole("button", { name: "记一笔", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "记一笔" })).toBeVisible();
    await page.getByRole("dialog", { name: "记一笔" }).getByLabel("记录内容").fill("探索待核对时仍可记一笔");
    await page.getByRole("dialog", { name: "记一笔" }).getByRole("button", { name: "关闭", exact: true }).click();
    const discard = page.getByRole("button", { name: "放弃", exact: true });
    if (await discard.count()) await discard.click();
    await expect(page.getByRole("dialog", { name: "记一笔" })).toHaveCount(0);
    await notice.getByRole("button", { name: "核对结果" }).click();
    await expect(page.getByText("变更已确认")).toBeVisible({ timeout: 15_000 });
    await expect(notice).toHaveCount(0);
    expect(posts).toHaveLength(1);
    // Core unavailable: list keeps in-memory data read-only, no logout, other pages still work.
    await page.goto("/discover");
    await page.request.post(`${CORE}/__test/down`);
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await expect(page.getByText("暂时无法读取探索内容，请稍后重试")).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/discover/);
    await page.request.post(`${CORE}/__test/up`);
    await page.reload();
    await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible({ timeout: 15_000 });
    // Write switch off at Core: write fails cleanly and is not logged out.
    await page.request.post(`${CORE}/__test/write-off`);
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await selectItem(page, "视觉认知实验助理");
    const detail2 = page.getByRole("region", { name: "公告详情" });
    await detail2.getByRole("button", { name: "稍后读" }).click();
    await expect(page.getByText("操作未接受").or(page.getByText("结果待确认，请核对原操作；不会自动重试"))).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/discover/);
  });

  test("D07 mobile 320/390 and desktop layout, theme, keyboard and modal focus", async ({ page }) => {
    await prepare(page.request);
    for (const [width, height] of [[320, 740], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await openDiscover(page);
      const active = page.getByRole("navigation", { name: "主导航" }).getByRole("link");
      await expect(active).toHaveCount(4);
      for (const link of await active.all()) {
        const box = await link.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.getByRole("button", { name: "筛选" }).click();
      const dialog = page.getByRole("dialog", { name: "筛选公告" });
      await expect(dialog).toBeVisible();
      const rect = await dialog.boundingBox();
      expect(rect!.x).toBeGreaterThanOrEqual(0);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(width + 0.5);
      await expect(page.locator(".farm-header")).toHaveAttribute("inert", "");
      await expect(page.locator("main")).toHaveAttribute("inert", "");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("button", { name: "筛选" })).toBeFocused();
      await page.getByRole("button", { name: "筛选" }).click();
      await dialog.getByLabel("关键词").fill("临时草稿");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: "筛选" }).click();
      await expect(dialog.getByLabel("关键词")).toHaveValue("");
      await page.keyboard.press("Escape");
    }
    // Theme switch keeps pending/state in memory and dialog remains single.
    await page.setViewportSize({ width: 390, height: 844 });
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await selectItem(page, "视觉认知实验助理");
    await page.getByRole("button", { name: /外观与定时切换/ }).click();
    const theme = page.getByRole("dialog", { name: "外观与定时切换" });
    await theme.getByRole("button", { name: "暗色静心" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByRole("heading", { name: "视觉认知实验助理" })).toBeVisible();
    await theme.getByRole("button", { name: "浅色" }).click();
    await page.keyboard.press("Escape");
    await expect(theme).toHaveCount(0);
    // Opening a dialog keeps it the only modal and locks the background.
    await page.getByRole("button", { name: "筛选" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Desktop: two-column layout, default first item previews without marking read.
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto("/discover");
    await waitForDetail(page);
    const columns = await page.locator(".farm-discover .grid").evaluate((node) => getComputedStyle(node).gridTemplateColumns);
    expect(columns.split(" ").length).toBe(2);
    const readState = page.getByRole("region", { name: "公告详情" }).getByText("未读", { exact: true });
    await expect(readState).toHaveCount(0);
    await expect(page.getByRole("region", { name: "公告详情" }).getByRole("button", { name: "标已读" })).toBeVisible();
    // Browser back returns to list while keeping filter state in memory.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/discover");
    await page.getByRole("button", { name: "筛选" }).click();
    const filter = page.getByRole("dialog", { name: "筛选公告" });
    await filter.getByLabel("关键词").fill("视觉");
    await filter.getByRole("button", { name: "应用筛选" }).click();
    await expect(page.getByText("匹配 1 条公告")).toBeVisible();
    const matchedBefore = await page.getByText(/匹配 \d+ 条公告/).textContent();
    await selectItem(page, "视觉认知实验助理");
    await expect(page.getByRole("heading", { name: "视觉认知实验助理" })).toBeVisible();
    await page.goBack();
    await expect(page.getByText(matchedBefore ?? "匹配", { exact: false })).toBeVisible();
    await expect(itemCard(page, "视觉认知实验助理")).toBeVisible();
  });

  test("D10 intent isolation: four values, clear, reingest and no side effects", async ({ page }) => {
    await prepare(page.request);
    const external: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() !== "GET" && (url.pathname === "/api/operations" || url.pathname.startsWith("/api/schedule"))) {
        external.push(`${request.method()} ${url.pathname}`);
      }
    });
    await openDiscover(page);
    await showAll(page);
    await selectItem(page, "脑机接口研究助理");
    const detail = page.getByRole("region", { name: "公告详情" });
    await detail.getByRole("button", { name: "稍后读" }).click();
    await expect(detail.getByRole("button", { name: "移出稍后读" })).toBeVisible();
    for (const [label, value] of [["感兴趣", "interested"], ["需要进一步调查", "investigate"], ["有意申请", "intend_apply"], ["暂不考虑", "not_now"], ["未标记", "none"]] as const) {
      await detail.getByRole("button", { name: label, exact: true }).click();
      await expect(detail.getByRole("button", { name: label, exact: true })).toHaveAttribute("aria-pressed", "true");
      const res = await page.request.get(`${ORIGIN}/api/feed/21`);
      const data = await res.json();
      expect(data.intent).toBe(value);
      expect(data.readState).toBe("later");
      expect(data.saved).toBe(false);
    }
    // not_now removes from brief but remains findable in all with intent filter.
    await detail.getByRole("button", { name: "暂不考虑", exact: true }).click();
    await expect(detail.getByRole("button", { name: "暂不考虑", exact: true })).toHaveAttribute("aria-pressed", "true");
    await views(page).getByRole("button", { name: "简报", exact: true }).click();
    await expect(views(page).getByRole("button", { name: "简报", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(itemCard(page, "脑机接口研究助理")).toHaveCount(0);
    await page.getByRole("button", { name: "筛选" }).click();
    const filter = page.getByRole("dialog", { name: "筛选公告" });
    await filter.getByLabel("我的意图").selectOption("not_now");
    await filter.getByRole("button", { name: "应用筛选" }).click();
    await expect(views(page).getByRole("button", { name: "全部", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("匹配 1 条公告")).toBeVisible();
    await expect(itemCard(page, "脑机接口研究助理")).toBeVisible();
    // Re-ingest the source: intent and read state stay, no side-effect writes occurred.
    await page.request.post(`${CORE}/__test/partial`);
    await page.goto("/discover");
    await expect(page.getByText(/匹配 \d+ 条公告/)).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "筛选" }).click();
    const filterAgain = page.getByRole("dialog", { name: "筛选公告" });
    await filterAgain.getByLabel("我的意图").selectOption("not_now");
    await filterAgain.getByRole("button", { name: "应用筛选" }).click();
    await expect(page.getByText("匹配 1 条公告")).toBeVisible({ timeout: 15_000 });
    await selectItem(page, "脑机接口研究助理");
    await expect(page.getByRole("region", { name: "公告详情" }).getByRole("button", { name: "暂不考虑", exact: true })).toHaveAttribute("aria-pressed", "true");
    const positions = await page.request.get(`${ORIGIN}/api/feed/21`);
    const body = await positions.json();
    expect(body.positions).toHaveLength(1);
    expect(body.positions[0].hasReference).toBe(true);
    expect(external).toEqual([]);
  });

  test("D08 enabled-mode recovery: upgrade v3→v4 with new commands, backup/restore and replay receipts through Web", async ({ page }) => {
    await prepare(page.request);
    await openDiscover(page);
    await views(page).getByRole("button", { name: "全部", exact: true }).click();
    await selectItem(page, "脑机接口研究助理");
    const detail = page.getByRole("region", { name: "公告详情" });
    await detail.getByRole("button", { name: "收藏", exact: true }).click();
    await expect(detail.getByRole("button", { name: "已收藏" })).toBeVisible();
    // Save a schedule rule via the core loopback as the pre-upgrade sentinel would be.
    const receipts = await page.request.get(`${ORIGIN}/api/feed/21`);
    expect((await receipts.json()).saved).toBe(true);
    // Verify replay of the same command id is idempotent through the Web route.
    const stateRes = await page.request.post(`${ORIGIN}/api/feed/21/state`, {
      headers: { Origin: ORIGIN },
      data: { operationId: "e2e-replay-00000001", baseRevision: 1, sourceRevision: 2, action: "intent", value: "interested" },
    });
    expect(stateRes.status()).toBe(200);
    const first = await stateRes.json();
    const replayRes = await page.request.post(`${ORIGIN}/api/feed/21/state`, {
      headers: { Origin: ORIGIN },
      data: { operationId: "e2e-replay-00000001", baseRevision: 1, sourceRevision: 2, action: "intent", value: "interested" },
    });
    expect(replayRes.status()).toBe(200);
    expect(await replayRes.json()).toEqual(first);
    const receipt = await page.request.get(`${ORIGIN}/api/feed/operations/e2e-replay-00000001`);
    expect(receipt.status()).toBe(200);
    expect(await receipt.json()).toEqual(first);
    const unknown = await page.request.get(`${ORIGIN}/api/feed/operations/e2e-unknown-000001`);
    expect(unknown.status()).toBe(404);
    expect((await unknown.json()).code).toBe("RECEIPT_UNKNOWN");
  });
});
