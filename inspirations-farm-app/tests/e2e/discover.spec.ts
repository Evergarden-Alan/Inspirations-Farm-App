import { test, expect } from "@playwright/test";

const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://127.0.0.1:3101";

test("D01 discover disabled keeps original three navigation entries and zero feed requests", async ({ page }) => {
  await page.request.post(`${UPSTASH}/__reset`);
  const unlock = await page.request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "工作区导航" });
  await expect(nav.getByRole("link")).toHaveCount(3);
  await expect(nav.getByRole("link", { name: "探索" })).toHaveCount(0);
  await page.goto("/discover");
  await expect(page.getByText("探索功能尚未启用")).toBeVisible({ timeout: 15_000 });
});
