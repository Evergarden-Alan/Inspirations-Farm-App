import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const ORIGIN = "http://localhost:3120";
export const UPSTASH = "http://127.0.0.1:3121";
export const CORE = "http://127.0.0.1:3111";

export async function login(page: Page) {
  await page.request.post(`${UPSTASH}/__reset`);
  const unlock = await page.request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
}

export async function resetResearch(request: APIRequestContext) {
  expect((await request.post(`${CORE}/__test/reset`)).status()).toBe(200);
}

export async function mockDailyEmpty(page: Page) {
  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, exists: false }) }));
}

export async function openResearch(page: Page) {
  await page.goto("/discover?section=research");
  await expect(page.getByRole("heading", { name: "林间科研简报" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: /收藏「Working Memory and Proof Search」/ })).toBeVisible({ timeout: 20_000 });
}

export function item(page: Page, title: string) {
  return page.locator("article").filter({ hasText: title }).first();
}
