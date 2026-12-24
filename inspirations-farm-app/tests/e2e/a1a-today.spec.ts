import { randomUUID } from "node:crypto";
import { test, expect, type APIRequestContext } from "@playwright/test";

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


async function login(request: APIRequestContext) {
  await request.post(`${UPSTASH}/__reset`);
  const unlock = await request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
}

function syntheticDetail(date: string, content: string, sha = "a".repeat(40)) {
  return {
    sourceId: "a1a-synthetic",
    date,
    path: `Journal/Daily/${date}.md`,
    sha,
    content,
  };
}

async function installSyntheticDay(page: import("@playwright/test").Page, date: string, content: string) {
  const detail = syntheticDetail(date, content);
  const payload = { ok: true, exists: true, path: detail.path, sha: detail.sha, content };
  await page.route(/\/api\/daily\?date=/, (route) => {
    const requested = new URL(route.request().url()).searchParams.get("date") ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(requested === date ? payload : { ok: true, exists: false }),
    });
  });
  await login(page.request);
  await page.goto("/");
  await page.waitForTimeout(300);
  await page.evaluate((eventDetail) => {
    window.dispatchEvent(new CustomEvent("daily:updated", { detail: eventDetail }));
  }, detail);
  return payload;
}

test("V09.1 多区同名只投影当日日程并保留原定位", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const planned = `planned-${suffix}`;
  const todayTask = `today-${suffix}`;
  const summaryTask = `summary-${suffix}`;
  const child = `child-${suffix}`;
  const content = [
    "---",
    `date: ${today}`,
    "---",
    "# 近期计划",
    "",
    `- [ ] ${planned} ^if-${randomUUID()}`,
    "",
    "---",
    "",
    "# 当日日程",
    "",
    `- [ ] ${todayTask} ^if-${randomUUID()}`,
    `\t- [ ] ${child} ^if-${randomUUID()}`,
    "",
    "---",
    "",
    "# 本日总结",
    "",
    `- [ ] ${summaryTask} ^if-${randomUUID()}`,
    "",
  ].join("\n");

  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    const payload = body.payload as { task?: { taskId?: string }; done?: boolean };
    const updated = content.replace(`- [ ] ${todayTask}`, payload.done ? `- [x] ${todayTask}` : `- [ ] ${todayTask}`);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: "committed",
        operationId: body.operationId,
        result: {
          path: `Journal/Daily/${today}.md`,
          content: updated,
          sha: "b".repeat(40),
          taskId: payload.task?.taskId,
        },
      }),
    });
  });

  await installSyntheticDay(page, today, content);
  await expect(page.getByText(todayTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("0 / 1")).toBeVisible();
  await expect(page.getByRole("button", { name: `标记「${planned}」为已完成` })).toHaveCount(0);
  await expect(page.getByRole("button", { name: `标记「${summaryTask}」为已完成` })).toHaveCount(0);
  await expect(page.getByRole("button", { name: `标记「${child}」为已完成` })).toBeVisible();
  await page.getByRole("button", { name: `标记「${todayTask}」为已完成` }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  expect(operationBodies[0].kind).toBe("setTaskDone");
  expect(operationBodies[0].targetDate).toBe(today);
  expect(operationBodies[0].baseRevision).toBe("a".repeat(40));
  const taskPayload = operationBodies[0].payload as { task: { lineNumber: number; text: string; taskId: string } };
  expect(taskPayload.task.text).toContain(todayTask);
  expect(taskPayload.task.lineNumber).toBeGreaterThan(8);
  expect(taskPayload.task.taskId).toBeTruthy();
});

test("V09.4 下一步确定性排序与暂缓/换一个", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const first = `first-${suffix}`;
  const second = `second-${suffix}`;
  const third = `third-${suffix}`;
  const content = [
    "---",
    `date: ${today}`,
    "---",
    "# 近期计划",
    "",
    "---",
    "",
    "# 当日日程",
    "",
    `- [ ] ${first} #p2 ^if-${randomUUID()}`,
    `- [ ] ${second} #p1 ^if-${randomUUID()}`,
    `- [ ] ${third} #p1 ^if-${randomUUID()}`,
    "",
    "---",
    "",
    "# 本日总结",
    "## 今日杂记",
    "",
  ].join("\n");

  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  await installSyntheticDay(page, today, content);
  const nextCard = page.locator(".farm-next-action");
  await expect(nextCard).toBeVisible({ timeout: 15_000 });
  await expect(nextCard).toContainText(second);
  await expect(nextCard.getByRole("button", { name: "换一个" })).toBeVisible();
  await nextCard.getByRole("button", { name: "换一个" }).click();
  await expect(nextCard).toContainText(third);
  await nextCard.getByRole("button", { name: "稍后" }).click();
  await expect(nextCard).toContainText(second);
  await page.getByRole("button", { name: "取消暂缓" }).click();
  await expect(page.getByRole("button", { name: "取消暂缓" })).toHaveCount(0);
  await expect(nextCard).toContainText(second);
});

test("D 外观定时与手动切换不改业务状态", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const taskText = `theme-task-${suffix}`;
  const content = [
    "---",
    `date: ${today}`,
    "---",
    "# 近期计划",
    "",
    "---",
    "",
    "# 当日日程",
    "",
    `- [ ] ${taskText} #p1 ^if-${randomUUID()}`,
    "",
    "---",
    "",
    "# 本日总结",
    "## 今日杂记",
    "",
  ].join("\n");

  await page.clock.install({ time: new Date(`${today}T17:59:00+08:00`) });
  const operationBodies: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/operations") {
      operationBodies.push(request.postDataJSON() as Record<string, unknown>);
    }
  });

  await installSyntheticDay(page, today, content);
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.clock.runFor(60_000);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("main").getByText(taskText, { exact: false }).first()).toBeVisible();

  await page.getByRole("button", { name: "浅色模式" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.clock.runFor(60_000);
  await expect(page.locator("html")).not.toHaveClass(/dark/);

  await page.getByRole("button", { name: /外观与定时切换/ }).click();
  const dialog = page.getByRole("dialog", { name: "外观与定时切换" });
  await expect(dialog).toBeVisible();
  const inputs = dialog.locator('input[type="time"]');
  await inputs.nth(0).fill("10:00");
  await inputs.nth(1).fill("10:00");
  await dialog.getByRole("button", { name: "应用时段并切至自动" }).click();
  await expect(dialog.getByRole("alert")).toContainText("请输入两个不同的时刻");
  expect(await page.evaluate(() => localStorage.getItem("farm:theme-hours:v1"))).toBeNull();
  await inputs.nth(0).fill("09:00");
  await inputs.nth(1).fill("11:00");
  await dialog.getByRole("button", { name: "应用时段并切至自动" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  expect(await page.evaluate(() => localStorage.getItem("farm:theme-hours:v1"))).toBe(
    JSON.stringify({ start: 540, end: 660 })
  );
  expect(operationBodies).toEqual([]);
});

test("日程结构缺失时只读提示且不显示可写清单", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const content = [
    "---",
    `date: ${today}`,
    "---",
    "# 近期计划",
    "",
    "- [ ] 计划任务",
    "",
    "---",
    "",
    "# 本日总结",
    "",
    "- [ ] 总结任务",
    "",
  ].join("\n");
  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  await installSyntheticDay(page, today, content);
  await expect(page.getByRole("alert").filter({ hasText: "日程结构需要核对" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByPlaceholder("添加任务...")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "标记「计划任务」为已完成" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "标记「总结任务」为已完成" })).toHaveCount(0);
  await expect(page.locator(".farm-next-action")).toContainText("缺少当日日程");
});

test("V09.4/.8 开始专注不发完成、零 extras/模型请求且旧日切新日 503 隔离", async ({ page }) => {
  test.setTimeout(120_000);
  const now = new Date();
  const shifted = new Date(now.getTime() - 4 * 3600 * 1000);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(shifted);
  const nextDay = new Date(new Date(`${today}T12:00:00+08:00`).getTime() + 86400_000)
    .toISOString()
    .slice(0, 10);
  const suffix = randomUUID().slice(0, 8);
  const first = `focus-a-${suffix}`;
  const second = `focus-b-${suffix}`;
  const content = [
    "---",
    `date: ${today}`,
    "---",
    "# 近期计划",
    "",
    "---",
    "",
    "# 当日日程",
    "",
    `- [ ] ${first} #p2 ^if-${randomUUID()}`,
    `- [ ] ${second} #p1 ^if-${randomUUID()}`,
    "",
    "---",
    "",
    "# 本日总结",
    "## 今日杂记",
    "",
  ].join("\n");
  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const requests: string[] = [];
  page.on("request", (request) => requests.push(`${request.method()} ${new URL(request.url()).pathname}`));
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: "committed",
        operationId: body.operationId,
        result: { path: `Journal/Daily/${today}.md`, content, sha: "b".repeat(40) },
      }),
    });
  });
  await installSyntheticDay(page, today, content);
  const nextCard = page.locator(".farm-next-action");
  await expect(nextCard).toContainText(second);
  await nextCard.getByRole("button", { name: "开始专注" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(operationBodies).toEqual([]);
  await page.getByRole("button", { name: "收起计时器，继续后台计时" }).click();
  expect(requests.some((item) => item.includes("/api/today/extras"))).toBe(false);
  expect(requests.some((item) => item.includes("/api/ai") || item.includes("/api/model"))).toBe(false);

  await page.clock.runFor(40_000);
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "503" }),
    })
  );
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.getByText(nextDay).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(first, { exact: false })).toHaveCount(0);
  await expect(page.getByText(second, { exact: false })).toHaveCount(0);
});
