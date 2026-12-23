import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";

const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://127.0.0.1:3101";

function logicalDate(now: Date): string {
  const shifted = new Date(now.getTime() - 4 * 3600 * 1000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(shifted);
}

test("task add and target-value done persist persistent IDs", async ({ page }) => {
  test.setTimeout(60_000);
  const today = logicalDate(new Date());
  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  await page.request.post(`${UPSTASH}/__reset`);
  const unlock = await page.request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
  await page.request.post(`${ORIGIN}/api/operations`, {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "createDaily",
      targetDate: today,
      targetId: null,
      baseRevision: null,
      payload: {},
    },
  });
  await page.goto("/");
  const createButton = page.getByRole("button", { name: "创建今日日程" });
  if (await createButton.isVisible().catch(() => false)) {
    await createButton.click();
  }
  const taskText = `E2E 任务 ${randomUUID().slice(0, 8)}`;
  await page.getByPlaceholder("添加任务...").fill(taskText);
  await page.getByRole("button", { name: "添加新任务" }).click();
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });

  let dailyContent = "";
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    dailyContent = String(data.content ?? "");
    return dailyContent;
  }, { timeout: 15_000 }).toContain(taskText);
  expect(dailyContent).toMatch(/\^if-[0-9a-f-]{36}/);

  await page.getByRole("button", { name: `标记「${taskText}」为已完成` }).click();
  await expect(page.getByRole("button", { name: `标记「${taskText}」为未完成` })).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    return String(data.content ?? "");
  }, { timeout: 15_000 }).toMatch(new RegExp(`- \\[x\\] ${taskText}.*\\^if-`));
});
