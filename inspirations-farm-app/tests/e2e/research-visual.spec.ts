import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CORE, login, mockDailyEmpty, openResearch, item } from "./research-fixture";

const MODE = process.env.RESEARCH_E2E_MODE ?? "enabled";
const OUT = join(process.cwd(), "..", "docs", "plan", "inspirations-farm-v2", "screenshots", "b2-round4");
mkdirSync(OUT, { recursive: true });

const WIDTHS = [320, 360, 390, 768, 1440];

async function openPaper(page: import("@playwright/test").Page) {
  await item(page, "Working Memory and Proof Search")
    .getByRole("button", { name: "Working Memory and Proof Search", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "材料详情" }).locator("h1")).toHaveText("Working Memory and Proof Search", { timeout: 20_000 });
}

async function switchTheme(page: import("@playwright/test").Page, theme: "light" | "dark") {
  await page.getByRole("button", { name: /外观与定时切换/ }).click();
  const dialog = page.getByRole("dialog", { name: "外观与定时切换" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("group", { name: "显示方式" }).getByRole("button", { name: theme === "dark" ? "暗色静心" : "浅色" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  test.skip(MODE !== "enabled", "requires research enabled");
  await mockDailyEmpty(page);
  await page.request.post(`${CORE}/__test/reset`);
  await login(page);
});

test("visual: list, detail, settings at five widths using the real theme entry", async ({ page }) => {
  test.setTimeout(180_000);
  for (const width of WIDTHS) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await openResearch(page);
      await switchTheme(page, scheme);
      const darkNow = await page.evaluate(() => document.documentElement.classList.contains("dark"));
      expect(darkNow, `theme entry at ${width}/${scheme}`).toBe(scheme === "dark");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `list overflow at ${width}/${scheme}`).toBeLessThanOrEqual(1);
      await page.screenshot({ path: join(OUT, `list-${width}-${scheme}.png`), fullPage: false });

      await openPaper(page);
      await page.getByRole("group", { name: "阅读方式" }).getByRole("button", { name: "研究精读" }).click();
      const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(detailOverflow, `detail overflow at ${width}/${scheme}`).toBeLessThanOrEqual(1);
      await page.screenshot({ path: join(OUT, `detail-${width}-${scheme}.png`), fullPage: false });
      await page.goto("/discover?section=research");
      await page.getByRole("button", { name: /收藏「Working Memory and Proof Search」/ }).waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "我的关注", exact: true }).click();
      await expect(page.getByRole("heading", { name: "我的关注" })).toBeVisible({ timeout: 20_000 });
      const settingsOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(settingsOverflow, `settings overflow at ${width}/${scheme}`).toBeLessThanOrEqual(1);
      await page.screenshot({ path: join(OUT, `settings-${width}-${scheme}.png`), fullPage: false });
    }
  }
});

test("visual: long title, keyboard focus return and dialog escape", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 800 });
  await openResearch(page);
  await openPaper(page);
  await page.evaluate(() => {
    const heading = document.querySelector('[data-research-detail] h1');
    if (heading) heading.textContent = "A very long synthetic research title that should wrap without causing horizontal overflow at narrow viewport widths and keep the reading controls reachable";
  });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(OUT, "detail-long-title-360.png"), fullPage: false });
  // Preview dialog returns focus to its trigger on Escape.
  const trigger = page.getByRole("button", { name: "阅读笔记预览" }).first();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "阅读笔记预览" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("visual: 200% zoom equivalent viewport stays readable and in order", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 720, height: 450 });
  await openResearch(page);
  await openPaper(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(OUT, "detail-zoom200.png"), fullPage: false });
});
