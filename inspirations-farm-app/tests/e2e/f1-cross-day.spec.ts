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

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

async function getDaily(request: APIRequestContext, date: string) {
  const response = await request.get(`${ORIGIN}/api/daily?date=${date}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function seedTask(request: APIRequestContext, date: string, taskText: string) {
  await request.post(`${UPSTASH}/__reset`);
  const unlock = await request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);

  let daily = await getDaily(request, date);
  if (!daily.exists) {
    const created = await request.post(`${ORIGIN}/api/operations`, {
      headers: { Origin: ORIGIN },
      data: {
        operationId: randomUUID(),
        kind: "createDaily",
        targetDate: date,
        targetId: null,
        baseRevision: null,
        payload: {},
      },
    });
    expect(created.status()).toBe(200);
    daily = await getDaily(request, date);
  }
  const added = await request.post(`${ORIGIN}/api/operations`, {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "addTask",
      targetDate: date,
      targetId: null,
      baseRevision: daily.sha,
      payload: { text: taskText, priority: "p2" },
    },
  });
  expect(added.status()).toBe(200);
  return getDaily(request, date);
}

function syntheticDaily(date: string, taskText: string) {
  const taskId = randomUUID();
  const content = `---\ndate: ${date}\n---\n# 当日日程\n\n- [ ] ${taskText} ^if-${taskId}\n`;
  return {
    content,
    tasks: [
      {
        id: 0,
        parentId: null,
        text: `${taskText} ^if-${taskId}`,
        displayText: taskText,
        sourceIdeaId: null,
        done: false,
        indentLevel: 0,
        indent: "",
        lineNumber: 5,
        priority: "p2",
        focusDuration: null,
        taskId,
      },
    ],
  };
}

function readyPayload(date: string, taskText: string, sha = "d".repeat(40)) {
  const synthetic = syntheticDaily(date, taskText);
  return {
    ok: true,
    exists: true,
    path: `Journal/Daily/${date}.md`,
    sha,
    content: synthetic.content,
    tasks: synthetic.tasks,
  };
}

test("R1 切日 503 时隐藏旧任务且零写请求", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  await seedTask(page.request, today, taskText);

  await page.goto("/");
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByPlaceholder("添加任务...").fill("draft-for-D");

  await page.clock.runFor(40_000);
  await expect(page.getByRole("status")).toContainText("新的一天已开始");

  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "503" }),
    })
  );
  const operationPosts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/operations") {
      operationPosts.push(request.url());
    }
  });

  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();

  await expect(page.getByText(nextDay).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(taskText, { exact: false })).toHaveCount(0);
  await expect(page.getByPlaceholder("添加任务...")).toHaveCount(0);
  await expect(page.getByText("读取失败", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /重试/ })).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp(`返回.*${today}`) })).toBeVisible();
  expect(operationPosts).toEqual([]);
});

test("R1 切日成功不把旧草稿带到新日", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;
  const newTask = `new-task-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  await seedTask(page.request, today, taskText);

  await page.goto("/");
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByPlaceholder("添加任务...").fill("draft-for-D");

  await page.clock.runFor(40_000);
  await expect(page.getByRole("status")).toContainText("新的一天已开始");

  const nextSha = "d".repeat(40);
  const nextContent = syntheticDaily(nextDay, nextTask).content;
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(readyPayload(nextDay, nextTask, nextSha)),
    })
  );

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    if (body.kind === "addTask") {
      const payload = body.payload as { text: string };
      const content = `${nextContent}- [ ] ${payload.text} ^if-${randomUUID()}\n`;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          state: "committed",
          operationId: body.operationId,
          result: { path: `Journal/Daily/${nextDay}.md`, content, sha: "e".repeat(40) },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: body.operationId }),
    });
  });

  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();

  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(taskText, { exact: false })).toHaveCount(0);
  const input = page.getByPlaceholder("添加任务...");
  await expect(input).toHaveValue("");

  await input.fill(newTask);
  await page.getByRole("button", { name: "添加新任务" }).click();
  await expect(page.getByText(newTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  const addOperation = operationBodies.find((body) => body.kind === "addTask");
  expect(addOperation?.targetDate).toBe(nextDay);
  expect(addOperation?.baseRevision).toBe(nextSha);
});
