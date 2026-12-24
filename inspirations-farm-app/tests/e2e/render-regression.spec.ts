import { test, expect } from "@playwright/test";

test("renders Mermaid and KaTeX without executing raw HTML", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/inspirations");
  await expect(page).toHaveURL(/\/login\?returnTo=%2Finspirations$/);
  await page.getByPlaceholder("农场密钥").fill("1234");
  await page.getByRole("button", { name: "进入农场" }).click();
  await expect(page).toHaveURL(/\/inspirations$/);

  await page.getByPlaceholder("搜索标题、内容、标签...").fill("Render fixture");
  await expect(page.getByText("Render fixture", { exact: true })).toBeVisible();
  await expect(page.locator(".mermaid-diagram svg").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".katex").first()).toBeVisible();
  await expect(page.getByText("图表渲染失败，请检查 Mermaid 语法")).toHaveCount(0);
  await expect(page.locator("img[onerror]")).toHaveCount(0);
  expect(await page.evaluate(() => window.__fixtureXss)).toBeUndefined();
  expect(pageErrors).toEqual([]);
});
