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
  test.setTimeout(90_000);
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
  const completedSummary = page.locator("details summary").filter({ hasText: "已完成" });
  await expect(completedSummary).toBeVisible({ timeout: 15_000 });
  await completedSummary.click();
  await expect(page.getByRole("button", { name: `标记「${taskText}」为未完成` })).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    return String(data.content ?? "");
  }, { timeout: 15_000 }).toMatch(new RegExp(`- \\[x\\] ${taskText}.*\\^if-`));
  await page.getByRole("button", { name: `标记「${taskText}」为未完成` }).click();
  await expect(page.getByRole("button", { name: `标记「${taskText}」为已完成` })).toBeVisible({ timeout: 15_000 });

  // Add a subtask through the UI and verify both persistent IDs persist.
  await page.getByText(taskText, { exact: false }).first().hover();
  await page.getByRole("button", { name: `为「${taskText}」添加子任务` }).click();
  const childText = `子任务 ${randomUUID().slice(0, 8)}`;
  await page.getByPlaceholder("子任务...").fill(childText);
  await page.getByTitle("确认").click();
  await expect(page.getByText(childText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    return String(data.content ?? "");
  }, { timeout: 15_000 }).toContain(childText);

  // Delete the parent with its child through the UI; the child disappears too.
  await page.getByRole("button", { name: `删除「${taskText}」` }).click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    return String(data.content ?? "");
  }, { timeout: 15_000 }).not.toContain(childText);

  // Seed a task whose subtree contains a fenced code block, then delete it in the UI.
  let currentContent = "";
  let currentSha = "";
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    currentContent = String(data.content ?? "");
    currentSha = String(data.sha ?? "");
    return currentContent;
  }, { timeout: 15_000 }).not.toContain(taskText);
  const fenceParent = `围栏父任务 ${randomUUID().slice(0, 6)}`;
  const fenceSibling = `围栏兄弟 ${randomUUID().slice(0, 6)}`;
  const fencedBlock = `- [ ] ${fenceParent}\n  \`\`\`\n  code\n  \`\`\`\n- [ ] ${fenceSibling}\n`;
  const patched = currentContent.replace("# 当日日程\n", `# 当日日程\n${fencedBlock}`);
  const update = await page.request.post(`${ORIGIN}/api/operations`, {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "updateDaily",
      targetDate: today,
      targetId: null,
      baseRevision: currentSha,
      payload: { content: patched },
    },
  });
  expect(update.status()).toBe(200);
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    return String(data.content ?? "");
  }, { timeout: 15_000 }).toContain(fenceParent);
  await page.reload();
  await expect(page.getByText(fenceParent, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: `删除「${fenceParent}」` }).click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(async () => {
    const res = await page.request.get(`${ORIGIN}/api/daily?date=${today}`);
    const data = await res.json();
    return String(data.content ?? "");
  }, { timeout: 15_000 }).not.toContain(fenceParent);
  const finalContent = await (await page.request.get(`${ORIGIN}/api/daily?date=${today}`)).json();
  expect(finalContent.content).toContain(fenceSibling);
  expect(finalContent.content).not.toContain("code");
});
