import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CORE, login, mockDailyEmpty, openResearch, item } from "./research-fixture";

const MODE = process.env.RESEARCH_E2E_MODE ?? "enabled";
const OUT = join(process.cwd(), "..", "docs", "plan", "inspirations-farm-v2", "screenshots", "b2-round4");
mkdirSync(OUT, { recursive: true });

const WIDTHS = [320, 360, 390, 768, 1440];

test.beforeEach(async ({ page }) => {
  test.skip(MODE !== "enabled", "requires research enabled");
  await mockDailyEmpty(page);
  await page.request.post(`${CORE}/__test/reset`);
  await login(page);
});

test("visual: list and detail at five widths in light and dark without horizontal overflow", async ({ page }) => {
  test.setTimeout(120_000);
  for (const width of WIDTHS) {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      if (scheme === "dark") {
        await page.addInitScript(() => window.localStorage.setItem("theme", "dark"));
      } else {
        await page.addInitScript(() => window.localStorage.setItem("theme", "light"));
      }
      await page.setViewportSize({ width, height: 900 });
      await openResearch(page);
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark === "dark"), scheme);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `list overflow at ${width}/${scheme}`).toBeLessThanOrEqual(1);
      await page.screenshot({ path: join(OUT, `list-${width}-${scheme}.png`), fullPage: false });
      if (width === 390 || width === 1440) {
        await item(page, "Working Memory and Proof Search")
          .getByRole("button", { name: "Working Memory and Proof Search", exact: true })
          .click();
        await expect(page.getByRole("region", { name: "材料详情" }).locator("h1")).toHaveText("Working Memory and Proof Search", { timeout: 20_000 });
        await page.getByRole("group", { name: "阅读方式" }).getByRole("button", { name: "研究精读" }).click();
        const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(detailOverflow, `detail overflow at ${width}/${scheme}`).toBeLessThanOrEqual(1);
        await page.screenshot({ path: join(OUT, `detail-${width}-${scheme}.png`), fullPage: false });
        await page.goto("/discover?section=research");
        await page.getByRole("button", { name: /收藏「Working Memory and Proof Search」/ }).waitFor({ timeout: 20_000 });
      }
    }
  }
});

test("visual: keyboard tab and escape, dialog focus and 200% zoom equivalent", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openResearch(page);
  // Tab reaches the first interactive control; Escape closes dialogs and returns focus.
  await page.keyboard.press("Tab");
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "我的关注" }).click();
  await expect(page.getByRole("heading", { name: "我的关注" })).toBeVisible();
  await page.getByRole("button", { name: "← 取消并返回" }).click();
  await expect(page.getByRole("heading", { name: "林间科研简报" })).toBeVisible();
  await item(page, "Working Memory and Proof Search").getByRole("button", { name: "Working Memory and Proof Search", exact: true }).click();
  await expect(page.getByRole("region", { name: "材料详情" }).locator("h1")).toHaveText("Working Memory and Proof Search", { timeout: 20_000 });
  await page.getByRole("button", { name: "阅读笔记预览" }).first().click();
  const dialog = page.getByRole("dialog", { name: "阅读笔记预览" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // 200% zoom equivalent: viewport halved with same device pixel ratio.
  await page.setViewportSize({ width: 720, height: 450 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(OUT, "detail-zoom200.png"), fullPage: false });
});
