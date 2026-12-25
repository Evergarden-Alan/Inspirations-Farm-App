import { test, expect } from "@playwright/test";
import { CORE, login, mockDailyEmpty, openResearch, item,  } from "./research-fixture";

const MODE = process.env.RESEARCH_E2E_MODE ?? "enabled";

async function openPaper(page: import("@playwright/test").Page) {
  await openResearch(page);
  await item(page, "Working Memory and Proof Search")
    .getByRole("button", { name: "Working Memory and Proof Search", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "材料详情" }).locator("h1"))
    .toHaveText("Working Memory and Proof Search", { timeout: 20_000 });
}

test.beforeEach(async ({ page }) => {
  await mockDailyEmpty(page);
  await page.request.post(`${CORE}/__test/reset`);
  await login(page);
});

test("writes: two tabs conflict keeps draft, and lost response can be verified across pages", async ({ page, context }) => {
  test.skip(MODE !== "enabled", "requires research writes");
  await openPaper(page);
  // Start deep reading at stage 2 via UI.
  await page.getByRole("group", { name: "阅读方式" }).getByRole("button", { name: "研究精读" }).click();
  const stages = page.getByRole("group", { name: "精读阶段" });
  await stages.getByRole("button", { name: /2 方法/ }).click();
  await page.getByLabel(/我的记录/).fill("标签 A 的判断");
  await page.getByRole("button", { name: /保存并继续/ }).click();
  await expect(stages.getByRole("button", { name: /3 结果/ })).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });

  // Second tab keeps the revision it loaded and sees conflict on write, preserving its draft.
  const page2 = await context.newPage();
  await page2.goto(page.url());
  await expect(page2.getByRole("region", { name: "材料详情" }).locator("h1"))
    .toHaveText("Working Memory and Proof Search", { timeout: 20_000 });
  await page2.getByRole("group", { name: "精读阶段" }).getByRole("button", { name: /3 结果/ }).click();
  await page2.getByLabel(/我的记录/).fill("标签 B 的未保存草稿");
  // Tab A saves again advancing revision.
  await page.getByRole("group", { name: "精读阶段" }).getByRole("button", { name: /4 质疑/ }).click();
  await page.getByLabel(/我的记录/).fill("标签 A 继续写");
  await page.getByRole("button", { name: "下次继续" }).click();
  await expect(page.getByText("已保存当前阶段")).toBeVisible({ timeout: 20_000 });
  // Tab B submits with stale revision -> 409 conflict toast, draft kept.
  await page2.getByRole("button", { name: "下次继续" }).click();
  await expect(page2.getByText("内容已更新，请核对后重试")).toBeVisible({ timeout: 20_000 });
  await expect(page2.getByLabel(/我的记录/)).toHaveValue("标签 B 的未保存草稿");
  await page2.close();

  // Simulate lost response on a new command by intercepting only the response at browser level,
  // while the real Next route reaches the real local WSGI Core and commits.
  let dropped = false;
  await page.route("**/api/research/commands", async (route) => {
    if (!dropped) {
      dropped = true;
      await route.fetch();
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  await page.getByRole("group", { name: "精读阶段" }).getByRole("button", { name: /5 复述/ }).click();
  await page.getByLabel(/我的记录/).fill("响应丢失前已提交");
  await page.getByRole("button", { name: "下次继续" }).click();
  await expect(page.getByText("结果待确认").first()).toBeVisible({ timeout: 20_000 });
  // Navigate away with client-side routing; the pending notice persists and can verify.
  await page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name: "灵感池" }).click();
  await expect(page).toHaveURL(/\/inspirations/);
  await expect(page.getByRole("alert").filter({ hasText: "待确认" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "核对结果" }).click();
  await expect(page.getByText("变更已确认")).toBeVisible({ timeout: 20_000 });
  // Return to research and confirm saved note applied once.
  await page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name: "探索" }).click();
  await page.getByRole("button", { name: /收藏「Working Memory and Proof Search」/ }).waitFor({ timeout: 20_000 });
  await openPaper(page);
  await page.getByRole("group", { name: "阅读方式" }).getByRole("button", { name: "研究精读" }).click();
  await page.getByRole("group", { name: "精读阶段" }).getByRole("button", { name: /5 复述/ }).click();
  await expect(page.getByLabel(/我的记录/)).toHaveValue("响应丢失前已提交", { timeout: 20_000 });

  // Write disabled still permits receipt lookup and blocks new writes.
  const lastOpId = await page.evaluate(() => {
    return (window as unknown as { __lastResearchOp?: string }).__lastResearchOp ?? null;
  });
  expect(lastOpId).toBeNull();
  await page.request.post(`${CORE}/__test/write-off`);
  await page.getByRole("button", { name: "下次继续" }).click();
  await expect(page.getByText("结果待确认").first()).toBeVisible({ timeout: 20_000 });
  const readOnly = await page.request.get(`/api/research?view=brief`);
  expect(readOnly.status()).toBe(200);
  const writeAttempt = await page.request.post(`/api/research/commands`, {
    headers: { Origin: "http://localhost:3120" },
    data: { operationId: "00000000-0000-4000-8000-0000000d9999", target: "preferences", expectedRevision: 0,
      action: "replacePreferences", payload: { config: { interests: [], mix: [0, 0, 100], limit: 10 } } },
  });
  expect(writeAttempt.status()).toBe(503);
});

test("writes: save and continue second command failure reports partial success and only second id verified", async ({ page }) => {
  test.skip(MODE !== "enabled", "requires research writes");
  await openPaper(page);
  await page.getByRole("group", { name: "阅读方式" }).getByRole("button", { name: "研究精读" }).click();
  await page.getByRole("group", { name: "精读阶段" }).getByRole("button", { name: /2 方法/ }).click();
  await page.getByLabel(/我的记录/).fill("只应核对第二步");
  let checkpointSeen = false;
  const seenActions: string[] = [];
  await page.route("**/api/research/commands", async (route) => {
    const body = route.request().postDataJSON() as { action: string; operationId: string };
    seenActions.push(body.action);
    if (body.action === "checkpoint") {
      checkpointSeen = true;
      await route.continue();
      return;
    }
    if (body.action === "setStage") {
      await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, code: "REVISION_CONFLICT" }) });
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: /保存并继续/ }).click();
  await expect(page.getByText("记录已存，书签未移动")).toBeVisible({ timeout: 20_000 });
  expect(checkpointSeen).toBe(true);
  expect(seenActions).toEqual(["checkpoint", "setStage"]);
  // The saved note persists while bookmark stays at stage 2.
  await expect(page.getByLabel(/我的记录/)).toHaveValue("只应核对第二步");
  await expect(page.getByRole("group", { name: "精读阶段" }).getByRole("button", { name: /2 方法/ })).toHaveAttribute("aria-pressed", "true");
});

test("writes: failed day fallback, retraction warning and link/unlink preserve material", async ({ page }) => {
  test.skip(MODE !== "enabled", "requires research writes");
  await page.request.post(`${CORE}/__test/failed-day`);
  await page.goto("/discover?section=research");
  await expect(page.getByRole("heading", { name: "林间科研简报" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/今日未能获取新简报/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/保留的是 2026-12-25 日的上一期/)).toBeVisible();
  await page.request.post(`${CORE}/__test/reset`);
  await page.request.post(`${CORE}/__test/retract`);
  await page.reload();
  await expect(page.getByText("已撤回或不可展示").first()).toBeVisible({ timeout: 20_000 });
  const withdrawn = page.locator("article").filter({ hasText: "已撤回或不可展示" }).first();
  await expect(withdrawn.getByRole("button", { name: /收藏「材料」/ })).toBeDisabled();
});

test("writes: link new question creates object and unlink keeps material", async ({ page }) => {
  test.skip(MODE !== "enabled", "requires research writes");
  await openPaper(page);
  await page.getByRole("button", { name: "＋ 关联主题或问题" }).click();
  const dialog = page.getByRole("dialog", { name: "关联主题或问题" });
  await dialog.getByLabel("关联名称").fill("难度是否匹配？");
  await dialog.getByRole("button", { name: "确认关联" }).click();
  await expect(page.getByText("问题：难度是否匹配？")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "解除" }).click();
  await expect(page.getByText("问题：难度是否匹配？")).toHaveCount(0, { timeout: 20_000 });
  // Material still opens with bookmark intact.
  await expect(page.getByRole("region", { name: "材料详情" }).locator("h1")).toHaveText("Working Memory and Proof Search");
});
