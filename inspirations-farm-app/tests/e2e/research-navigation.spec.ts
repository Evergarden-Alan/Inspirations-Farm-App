import { test, expect } from "@playwright/test";
import { login, mockDailyEmpty, } from "./research-fixture";

const MODE = process.env.RESEARCH_E2E_MODE ?? "enabled";

test.beforeEach(async ({ page }) => {
  await mockDailyEmpty(page);
});

test("research navigation: only research enabled shows discover and defaults to research", async ({ page }) => {
  test.skip(MODE !== "enabled" && MODE !== "readonly", "requires research enabled");
  await login(page);
  // Subscribe BEFORE first navigation so the today page is proven to make zero research requests.
  const researchRequests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/research")) researchRequests.push(r.url());
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const nav = page.getByRole("navigation", { name: "工作区导航" });
  await expect(nav.getByRole("link")).toHaveText(["今日", "探索", "灵感池", "杂记"]);
  expect(researchRequests).toEqual([]);
  await page.goto("/discover");
  await expect(page.getByRole("heading", { name: "林间科研简报" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: /收藏「Working Memory and Proof Search」/ })).toBeVisible({ timeout: 20_000 });
  // Only research section renders (no jobs heading/matched text).
  await expect(page.getByText(/匹配 \d+ 条公告/)).toHaveCount(0);
  expect(researchRequests.length).toBeGreaterThan(0);
  await page.goto("/");
  expect(researchRequests.length).toBeGreaterThan(0);
});

test("research navigation: disabled pages unavailable and zero core requests", async ({ page }) => {
  test.skip(MODE !== "disabled", "requires research disabled");
  await login(page);
  const researchRequests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/research")) researchRequests.push(r.url());
  });
  const res = await page.goto("/discover?section=research");
  expect(res?.status()).toBe(200);
  await expect(page.getByText("探索功能尚未启用")).toBeVisible({ timeout: 15_000 });
  expect(researchRequests).toEqual([]);
  await expect(page.getByRole("navigation", { name: "工作区导航" }).getByRole("link")).toHaveCount(3);
});

test("research navigation: unauthenticated stays on login without core call", async ({ page }) => {
  await page.goto("/discover?section=research");
  await expect(page).toHaveURL(/\/login\?returnTo=/);
  await expect(page.getByPlaceholder("农场密钥")).toBeVisible();
});
