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

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

test("04:00 boundary shows switch notice and keeps writing old viewDate until click", async ({ page }) => {
  test.setTimeout(60_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  await page.clock.install({ time: new Date(`${nextDay}T03:59:30+08:00`) });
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
  await expect(page.getByText(today).first()).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);

  await page.clock.runFor(60_000);
  const notice = page.getByRole("status");
  await expect(notice).toContainText("新的一天已开始");
  await expect(page.getByText(today).first()).toBeVisible();

  const taskText = `边界任务 ${randomUUID().slice(0, 8)}`;
  await page.getByPlaceholder("添加任务...").fill(taskText);
  await page.getByRole("button", { name: "添加新任务" }).click();
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    return String(data.content ?? "");
  }, { timeout: 15_000 }).toContain(taskText);

  await notice.getByRole("button", { name: `切换到 ${nextDay}` }).click();
  await expect(page.getByText(nextDay).first()).toBeVisible();
});
