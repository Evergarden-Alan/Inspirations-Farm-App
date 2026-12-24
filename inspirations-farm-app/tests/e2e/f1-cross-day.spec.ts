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

async function seedTask(page: import("@playwright/test").Page, date: string, taskText: string) {
  await page.request.post(`${UPSTASH}/__reset`);
  const unlock = await page.request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);

  const synthetic = syntheticDaily(date, taskText);
  const sha = "1".repeat(40);
  const path = `Journal/Daily/${date}.md`;
  const payload = {
    ok: true,
    exists: true,
    date,
    path,
    sha,
    content: synthetic.content,
    tasks: synthetic.tasks,
  };
  await page.route(new RegExp(`/api/daily\\?date=${date}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(payload),
    })
  );
  const store = page as unknown as { __seededDaily?: Record<string, unknown> };
  store.__seededDaily = payload;
  return { ...payload };
}

async function openSeededDay(page: import("@playwright/test").Page) {
  await page.goto("/");
  const store = page as unknown as { __seededDaily?: Record<string, unknown> };
  const payload = store.__seededDaily as
    | { date?: string; path?: string; sha?: string; content?: string }
    | undefined;
  if (!payload?.path || !payload.sha || !payload.content) return;
  await page.waitForTimeout(300);
  const date = payload.date ?? payload.path.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
  if (!date) return;
  await page.evaluate(
    ({ date: d, path, sha, content }) => {
      window.dispatchEvent(
        new CustomEvent("daily:updated", {
          detail: { sourceId: "synthetic-seed", date: d, path, sha, content },
        })
      );
    },
    { date, path: payload.path, sha: payload.sha, content: payload.content }
  );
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
  await seedTask(page, today, taskText);

  await openSeededDay(page);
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
  await seedTask(page, today, taskText);

  await openSeededDay(page);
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

test("R1 草稿与子任务按日期隔离并在返回原日恢复", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });

  const dSha = String(seededDaily.sha);
  const dPayload = {
    ok: true,
    exists: true,
    path: seededDaily.path,
    sha: dSha,
    content: seededDaily.content,
    tasks: seededDaily.tasks,
  };
  await page.route(new RegExp(`/api/daily\\?date=${today}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dPayload),
    })
  );
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "503" }),
    })
  );

  await page.getByPlaceholder("添加任务...").fill("draft-for-D");
  await page.getByText(taskText, { exact: false }).first().hover();
  await page
    .getByRole("button", { name: `为「${taskText}」添加子任务` })
    .click();
  await page.getByPlaceholder("子任务...").fill("sub-for-D");

  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.getByText("读取失败", { exact: false }).first()).toBeVisible();
  await expect(page.getByPlaceholder("添加任务...")).toHaveCount(0);
  await expect(page.getByPlaceholder("子任务...")).toHaveCount(0);

  await page.getByRole("button", { name: new RegExp(`返回.*${today}`) }).click();
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByPlaceholder("添加任务...")).toHaveValue("draft-for-D");
  await expect(page.getByPlaceholder("子任务...")).toHaveValue("sub-for-D");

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
        result: { path: dPayload.path, content: dPayload.content, sha: dSha },
      }),
    });
  });
  await page.getByTitle("确认").click();
  await expect.poll(() => operationBodies.length).toBe(1);
  expect(operationBodies[0].kind).toBe("addSubtask");
  expect(operationBodies[0].targetDate).toBe(today);
  const payload = operationBodies[0].payload as { parent: { taskId: string } };
  const seededTask = dPayload.tasks.find((task: { displayText: string }) =>
    task.displayText.includes(taskText)
  );
  expect(payload.parent.taskId).toBe(seededTask!.taskId);
});

test("R1 新日草稿独立保存且返回后不被原日草稿覆盖", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const dayAfterNext = addDays(today, 2);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  await seedTask(page, today, taskText);

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByPlaceholder("添加任务...").fill("draft-for-D");

  const d1Sha = "a".repeat(40);
  const d1Payload = readyPayload(nextDay, nextTask, d1Sha);
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(d1Payload),
    })
  );
  await page.route(new RegExp(`/api/daily\\?date=${dayAfterNext}$`), (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "503" }),
    })
  );

  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByPlaceholder("添加任务...")).toHaveValue("");
  await page.getByPlaceholder("添加任务...").fill("draft-for-D1");

  await page.clock.runFor(24 * 60 * 60 * 1000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${dayAfterNext}` })
    .click();
  await expect(page.getByText("读取失败", { exact: false }).first()).toBeVisible();
  await expect(page.getByPlaceholder("添加任务...")).toHaveCount(0);

  await page.getByRole("button", { name: new RegExp(`返回.*${nextDay}`) }).click();
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByPlaceholder("添加任务...")).toHaveValue("draft-for-D1");
  await expect(page.getByText(taskText, { exact: false })).toHaveCount(0);
});

test("R1 待核对操作按日期归属且不覆盖当前新日快照", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;
  const pendingDText = `pending-D-${suffix}`;
  const pendingD1Text = `pending-D1-${suffix}`;
  const opIdD = randomUUID();
  const opIdD1 = randomUUID();

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  await seedTask(page, today, taskText);

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });

  const oldDayDailyRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/daily" && url.searchParams.get("date") === today) {
      oldDayDailyRequests.push(request.url());
    }
  });

  const nextSha = "b".repeat(40);
  const nextPayload = readyPayload(nextDay, nextTask, nextSha);
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(nextPayload),
    })
  );

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    const targetDate = body.targetDate;
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        state: "pending_verification",
        operationId: targetDate === today ? opIdD : opIdD1,
      }),
    });
  });

  const statusRequests: string[] = [];
  let statusAttempts = 0;
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    const url = route.request().url();
    statusRequests.push(url);
    if (url.endsWith(opIdD)) {
      statusAttempts += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          state: statusAttempts === 1 ? "pending_verification" : "committed",
          operationId: opIdD,
          revision: statusAttempts === 1 ? null : "e".repeat(40),
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "pending_verification", operationId: opIdD1, revision: null }),
    });
  });

  await page.getByPlaceholder("添加任务...").fill(pendingDText);
  await page.getByRole("button", { name: "添加新任务" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "添加新任务" })).toBeDisabled();

  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })
  ).toBeVisible();
  await page.getByPlaceholder("添加任务...").fill(pendingD1Text);
  await page.getByRole("button", { name: "添加新任务" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${nextDay} 结果待确认` })
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "添加新任务" })).toBeDisabled();

  const dNotice = page
    .getByRole("alert")
    .filter({ hasText: `原日期 ${today} 结果待确认` });
  await dNotice.getByRole("button", { name: "核对结果" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })
  ).toBeVisible();
  await dNotice.getByRole("button", { name: "核对结果" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })
  ).toHaveCount(0);
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${nextDay} 结果待确认` })
  ).toBeVisible();
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible();
  await expect(page.getByText(taskText, { exact: false })).toHaveCount(0);
  expect(statusRequests.length).toBe(2);
  expect(new Set(statusRequests).size).toBe(1);
  expect(statusRequests[0]).toContain(opIdD);
  expect(oldDayDailyRequests).toEqual([]);
  expect(operationBodies.filter((body) => body.kind === "addTask").length).toBe(2);
});

test("R1 旧日专注会话跨日保留并按原日期保存", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;
  const ownerId = "f1-tab-owner";

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);
  const seededTask = seededDaily.tasks.find((task: { displayText: string }) =>
    task.displayText.includes(taskText)
  );
  expect(seededTask).toBeTruthy();
  const locator = {
    lineNumber: seededTask!.lineNumber,
    text: seededTask!.text,
    indent: seededTask!.indent,
    indentLevel: seededTask!.indentLevel,
    parentText: null,
    parentOccurrence: null,
    occurrence: 0,
    siblingCount: 1,
    taskId: seededTask!.taskId,
  };
  const focusState = {
    version: 3,
    sessionId: randomUUID(),
    ownerId,
    date: today,
    path: seededDaily.path,
    task: locator,
    targetMode: "task",
    sessions: [{ taskLocator: locator, elapsedSeconds: 120, baseDurationSeconds: 0 }],
    activeSessionIndex: 0,
    segmentStartedAt: 0,
    segmentElapsedSeconds: 0,
    isPaused: true,
  };
  await page.addInitScript(
    ({ ownerId: seedOwnerId, focusState: seedFocusState }) => {
      sessionStorage.setItem("farm_focus_tab_id", seedOwnerId);
      localStorage.setItem("farm_focus_timer", JSON.stringify(seedFocusState));
    },
    { ownerId, focusState }
  );

  const dPayload = {
    ok: true,
    exists: true,
    path: seededDaily.path,
    sha: seededDaily.sha,
    content: seededDaily.content,
    tasks: seededDaily.tasks,
  };
  const nextSha = "8".repeat(40);
  const nextPayload = readyPayload(nextDay, nextTask, nextSha);
  let nextMode: "503" | "ready" = "503";
  const dailyRequests: string[] = [];
  await page.route(/\/api\/daily\?date=/, (route) => {
    const date = new URL(route.request().url()).searchParams.get("date") ?? "";
    dailyRequests.push(date);
    if (date === today) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(dPayload),
      });
    }
    if (date === nextDay) {
      if (nextMode === "503") {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: "503" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(nextPayload),
      });
    }
    return route.continue();
  });

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    if (body.kind === "saveFocusSession") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          state: "committed",
          operationId: body.operationId,
          result: {
            path: seededDaily.path,
            content: seededDaily.content,
            sha: "9".repeat(40),
            sessionId: (body.payload as { sessionId: string }).sessionId,
          },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: body.operationId }),
    });
  });

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByRole("button", { name: "结束专注并保存" })).toBeVisible();

  await page.clock.runFor(40_000);
  const switchButton = page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` });
  await expect(switchButton).toBeVisible();
  await switchButton.evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText("读取失败", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(
    await page.evaluate(() => {
      const raw = localStorage.getItem("farm_focus_timer");
      return raw ? (JSON.parse(raw) as { sessionId?: string }).sessionId : null;
    })
  ).toBe(focusState.sessionId);
  const recoveryBanner = page
    .getByRole("alert")
    .filter({ hasText: `发现 ${today} 未保存的专注记录` });
  await expect(recoveryBanner).toBeVisible();
  await expect(recoveryBanner.getByRole("button", { name: "继续原日期计时" })).toBeVisible();
  await expect(recoveryBanner.getByRole("button", { name: "保存到原日期" })).toBeVisible();
  await expect(recoveryBanner.getByRole("button", { name: "丢弃" })).toBeVisible();

  nextMode = "ready";
  await page
    .getByRole("button", { name: /重试/ })
    .evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByRole("alert").filter({ hasText: `发现 ${today} 未保存的专注记录` })
  ).toBeVisible();

  await page.getByRole("button", { name: "结束专注并保存" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  const saveOperation = operationBodies[0];
  expect(saveOperation.kind).toBe("saveFocusSession");
  expect(saveOperation.targetDate).toBe(today);
  expect(saveOperation.baseRevision).toBe(seededDaily.sha);
  const savePayload = saveOperation.payload as {
    sessionId: string;
    sessions: Array<{ additionalSeconds: number }>;
  };
  expect(savePayload.sessionId).toBe(focusState.sessionId);
  expect(savePayload.sessions[0].additionalSeconds).toBe(120);
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible();
  await expect(page.locator("main").getByText(taskText, { exact: false })).toHaveCount(0);
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("farm_focus_timer")))
    .toBeNull();
  expect(dailyRequests).toContain(today);
});

test("R1 未点击切换时保持原日期并写入原日", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const newTask = `no-click-D-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  const input = page.getByPlaceholder("添加任务...");
  await input.fill("draft-for-D");

  const nextDayRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(`/api/daily?date=${nextDay}`)) nextDayRequests.push(request.url());
  });
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    if (body.kind === "addTask") {
      const payload = body.payload as { text: string };
      const content = `${seededDaily.content}\n- [ ] ${payload.text} ^if-${randomUUID()}\n`;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          state: "committed",
          operationId: body.operationId,
          result: { path: seededDaily.path, content, sha: "7".repeat(40) },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: body.operationId }),
    });
  });

  await page.clock.runFor(40_000);
  await expect(page.getByRole("status")).toContainText("新的一天已开始");
  await expect(page.getByText(today, { exact: false }).first()).toBeVisible();
  await expect(input).toHaveValue("draft-for-D");
  expect(nextDayRequests).toEqual([]);

  await input.fill(newTask);
  await page.getByRole("button", { name: "添加新任务" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  expect(operationBodies[0].kind).toBe("addTask");
  expect(operationBodies[0].targetDate).toBe(today);
  expect(operationBodies[0].baseRevision).toBe(seededDaily.sha);
  await expect(page.getByText(newTask, { exact: false }).first()).toBeVisible();
  await expect(page.getByText(today, { exact: false }).first()).toBeVisible();
  expect(nextDayRequests).toEqual([]);
});

test("R1 旧日延迟写回不覆盖新日快照", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;
  const oldTaskText = `late-D-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });

  const nextPayload = readyPayload(nextDay, nextTask, "5".repeat(40));
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(nextPayload),
    })
  );

  let releaseOld: (() => void) | undefined;
  const releasePromise = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    await releasePromise;
    const payload = body.payload as { text?: string };
    const content = `${seededDaily.content}\n- [ ] ${payload.text ?? "late"} ^if-${randomUUID()}\n`;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: "committed",
        operationId: body.operationId,
        result: { path: seededDaily.path, content, sha: "4".repeat(40) },
      }),
    });
  });

  await page.getByPlaceholder("添加任务...").fill(oldTaskText);
  await page.getByRole("button", { name: "添加新任务" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(taskText, { exact: false })).toHaveCount(0);

  releaseOld?.();
  await page.waitForTimeout(500);
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible();
  await expect(page.getByText(oldTaskText, { exact: false })).toHaveCount(0);
  await expect(page.getByText(taskText, { exact: false })).toHaveCount(0);
  expect(operationBodies[0].kind).toBe("addTask");
  expect(operationBodies[0].targetDate).toBe(today);
  expect(operationBodies[0].baseRevision).toBe(seededDaily.sha);
});

test("R1 待核对的专注保存确认后清理对应会话", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const opId = randomUUID();

  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });

  const dPayload = {
    ok: true,
    exists: true,
    path: seededDaily.path,
    sha: seededDaily.sha,
    content: seededDaily.content,
    tasks: seededDaily.tasks,
  };
  await page.route(new RegExp(`/api/daily\\?date=${today}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dPayload),
    })
  );

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    if (body.kind === "saveFocusSession") {
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, state: "pending_verification", operationId: opId }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: body.operationId }),
    });
  });
  const statusRequests: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: opId, revision: "c".repeat(40) }),
    });
  });

  await page.getByText(taskText, { exact: false }).first().hover();
  await page.getByRole("button", { name: `为「${taskText}」开始计时` }).click();
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 15_000 });
  await page.clock.runFor(5_000);
  await page.getByRole("button", { name: "结束专注并保存" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  await expect(page.getByText("保存失败，计时仍已保留，请检查网络后重试。")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("farm_focus_timer"))).not.toBeNull();

  const notice = page
    .getByRole("alert")
    .filter({ hasText: `原日期 ${today} 结果待确认` });
  await expect(notice).toBeVisible();
  await notice
    .getByRole("button", { name: "核对结果" })
    .evaluate((element) => (element as HTMLElement).click());
  await expect.poll(() => statusRequests.length).toBe(1);
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })
  ).toHaveCount(0);
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("farm_focus_timer")))
    .toBeNull();
  await expect(page.getByRole("button", { name: `为「${taskText}」开始计时` })).toBeVisible();
});

test("R1 旧日待核对专注确认不覆盖当前新日", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;
  const ownerId = "f1-tab-owner";
  const opId = randomUUID();

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);
  const seededTask = seededDaily.tasks.find((task: { displayText: string }) =>
    task.displayText.includes(taskText)
  );
  expect(seededTask).toBeTruthy();
  const locator = {
    lineNumber: seededTask!.lineNumber,
    text: seededTask!.text,
    indent: seededTask!.indent,
    indentLevel: seededTask!.indentLevel,
    parentText: null,
    parentOccurrence: null,
    occurrence: 0,
    siblingCount: 1,
    taskId: seededTask!.taskId,
  };
  const focusState = {
    version: 3,
    sessionId: randomUUID(),
    ownerId,
    date: today,
    path: seededDaily.path,
    task: locator,
    targetMode: "task",
    sessions: [{ taskLocator: locator, elapsedSeconds: 30, baseDurationSeconds: 0 }],
    activeSessionIndex: 0,
    segmentStartedAt: 0,
    segmentElapsedSeconds: 0,
    isPaused: true,
  };
  await page.addInitScript(
    ({ ownerId: seedOwnerId, focusState: seedFocusState }) => {
      sessionStorage.setItem("farm_focus_tab_id", seedOwnerId);
      localStorage.setItem("farm_focus_timer", JSON.stringify(seedFocusState));
    },
    { ownerId, focusState }
  );

  const dPayload = {
    ok: true,
    exists: true,
    path: seededDaily.path,
    sha: seededDaily.sha,
    content: seededDaily.content,
    tasks: seededDaily.tasks,
  };
  const nextPayload = readyPayload(nextDay, nextTask, "b".repeat(40));
  const todayRequests: string[] = [];
  await page.route(/\/api\/daily\?date=/, (route) => {
    const date = new URL(route.request().url()).searchParams.get("date") ?? "";
    if (date === today) {
      todayRequests.push(date);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(dPayload),
      });
    }
    if (date === nextDay) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(nextPayload),
      });
    }
    return route.continue();
  });

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    if (body.kind === "saveFocusSession") {
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, state: "pending_verification", operationId: opId }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: body.operationId }),
    });
  });
  await page.route(/\/api\/operations\/[^/]+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: opId, revision: "c".repeat(40) }),
    })
  );

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 15_000 });
  await page.clock.runFor(40_000);
  await page.getByRole("button", { name: "结束专注并保存" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  await expect(page.getByText("保存失败，计时仍已保留，请检查网络后重试。")).toBeVisible();

  const switchButton = page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` });
  await expect(switchButton).toBeVisible();
  await switchButton.evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  const notice = page
    .getByRole("alert")
    .filter({ hasText: `原日期 ${today} 结果待确认` });
  await expect(notice).toBeVisible();
  await notice
    .getByRole("button", { name: "核对结果" })
    .evaluate((element) => (element as HTMLElement).click());
  await expect(
    page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })
  ).toHaveCount(0);
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("farm_focus_timer")))
    .toBeNull();
  await expect(page.getByText(nextTask, { exact: false }).first()).toBeVisible();
  await expect(page.locator("main").getByText(taskText, { exact: false })).toHaveCount(0);
  expect(todayRequests).toEqual([]);
});

test("R1 切到空白新日时提供返回原日", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);

  await openSeededDay(page);
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });

  const dPayload = {
    ok: true,
    exists: true,
    path: seededDaily.path,
    sha: seededDaily.sha,
    content: seededDaily.content,
    tasks: seededDaily.tasks,
  };
  await page.route(new RegExp(`/api/daily\\?date=${today}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dPayload),
    })
  );
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, exists: false }),
    })
  );

  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.getByText("今天还是一张白纸")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(taskText, { exact: false })).toHaveCount(0);

  const returnButton = page.getByRole("button", { name: new RegExp(`返回.*${today}`) });
  await expect(returnButton).toBeVisible();
  await returnButton.click();
  await expect(page.getByText(taskText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
});

test("R1 保存途中同日快照更新不误报失败", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const ownerId = "f1-tab-owner";

  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);
  const seededTask = seededDaily.tasks.find((task: { displayText: string }) =>
    task.displayText.includes(taskText)
  );
  expect(seededTask).toBeTruthy();
  const locator = {
    lineNumber: seededTask!.lineNumber,
    text: seededTask!.text,
    indent: seededTask!.indent,
    indentLevel: seededTask!.indentLevel,
    parentText: null,
    parentOccurrence: null,
    occurrence: 0,
    siblingCount: 1,
    taskId: seededTask!.taskId,
  };
  const focusState = {
    version: 3,
    sessionId: randomUUID(),
    ownerId,
    date: today,
    path: seededDaily.path,
    task: locator,
    targetMode: "task",
    sessions: [{ taskLocator: locator, elapsedSeconds: 45, baseDurationSeconds: 0 }],
    activeSessionIndex: 0,
    segmentStartedAt: 0,
    segmentElapsedSeconds: 0,
    isPaused: true,
  };
  await page.addInitScript(
    ({ ownerId: seedOwnerId, focusState: seedFocusState }) => {
      sessionStorage.setItem("farm_focus_tab_id", seedOwnerId);
      localStorage.setItem("farm_focus_timer", JSON.stringify(seedFocusState));
    },
    { ownerId, focusState }
  );

  const dPayload = {
    ok: true,
    exists: true,
    path: seededDaily.path,
    sha: seededDaily.sha,
    content: seededDaily.content,
    tasks: seededDaily.tasks,
  };
  await page.route(new RegExp(`/api/daily\\?date=${today}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dPayload),
    })
  );

  let releaseSave: (() => void) | undefined;
  const releasePromise = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    await releasePromise;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: "committed",
        operationId: body.operationId,
        result: {
          path: seededDaily.path,
          content: seededDaily.content,
          sha: "a".repeat(40),
          sessionId: (body.payload as { sessionId: string }).sessionId,
        },
      }),
    });
  });

  await openSeededDay(page);
  await expect(page.locator("main").getByText(taskText, { exact: false }).first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "结束专注并保存" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);

  await page.evaluate(
    ({ date, path, sha, content }) => {
      window.dispatchEvent(
        new CustomEvent("daily:updated", {
          detail: { sourceId: "other-tab", date, path, sha, content },
        })
      );
    },
    {
      date: today,
      path: seededDaily.path,
      sha: "d".repeat(40),
      content: `${seededDaily.content}\n`,
    }
  );
  await expect(page.locator("main").getByText(taskText, { exact: false }).first()).toBeVisible();

  releaseSave?.();
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("farm_focus_timer")))
    .toBeNull();
  await expect(page.getByText("保存失败，计时仍已保留，请检查网络后重试。")).toHaveCount(0);
  expect(operationBodies[0].kind).toBe("saveFocusSession");
  expect(operationBodies[0].targetDate).toBe(today);
  expect(operationBodies[0].baseRevision).toBe(seededDaily.sha);
  await expect(page.locator("main").getByText(taskText, { exact: false }).first()).toBeVisible();
});

test("R1 冲突重载后旧删除确认不绑定到其他任务", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const taskA = `shift-A-${suffix}`;
  const taskB = `shift-B-${suffix}`;
  const taskC = `shift-C-${suffix}`;

  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const multiContent = [
    "---",
    `date: ${today}`,
    "---",
    "# 当日日程",
    "",
    `- [ ] ${taskA} ^if-${ids[0]}`,
    `- [ ] ${taskB} ^if-${ids[1]}`,
    `- [ ] ${taskC} ^if-${ids[2]}`,
    "",
  ].join("\n");
  const multiPayload = {
    ok: true,
    exists: true,
    date: today,
    path: `Journal/Daily/${today}.md`,
    sha: "1".repeat(40),
    content: multiContent,
    tasks: [taskA, taskB, taskC].map((text, index) => ({
      id: index,
      parentId: null,
      text: `${text} ^if-${ids[index]}`,
      displayText: text,
      sourceIdeaId: null,
      done: false,
      indentLevel: 0,
      indent: "",
      lineNumber: 4 + index,
      priority: "p2",
      focusDuration: null,
      taskId: ids[index],
    })),
  };
  await page.route(new RegExp(`/api/daily\\?date=${today}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(multiPayload),
    })
  );
  const taskBIndex = 1;
  await page.request.post(`${UPSTASH}/__reset`);
  const unlock = await page.request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);

  const store = page as unknown as { __seededDaily?: Record<string, unknown> };
  store.__seededDaily = multiPayload;
  await openSeededDay(page);
  await expect(page.getByText(taskB, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByText(taskB, { exact: false }).first().hover();
  await page.getByRole("button", { name: `删除「${taskB}」` }).click();
  await expect(page.locator('[id^="delete-task-"]')).toHaveCount(1);

  const reloadTexts = [taskB];
  while (reloadTexts.length <= taskBIndex) {
    reloadTexts.push(`reload-${reloadTexts.length}-${suffix}`);
  }
  const reloadContent = `---\ndate: ${today}\n---\n# 当日日程\n\n${reloadTexts
    .map((text) => `- [ ] ${text} ^if-${randomUUID()}`)
    .join("\n")}\n`;
  await page.route(new RegExp(`/api/daily\\?date=${today}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        exists: true,
        path: `Journal/Daily/${today}.md`,
        sha: "3".repeat(40),
        content: reloadContent,
      }),
    })
  );
  await page.route(/\/api\/operations$/, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, code: "STALE_REVISION", error: "stale" }),
    })
  );

  await page.getByRole("button", { name: `标记「${taskA}」为已完成` }).click();
  await expect(page.getByText(taskA, { exact: false })).toHaveCount(0);
  await expect(page.locator('[id^="delete-task-"]')).toHaveCount(0);
  await expect(page.getByText("操作冲突，请刷新重试")).toHaveCount(0);
});

test("R1 旧日恢复提示可直接丢弃且不打开计时器", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);
  const seededTask = seededDaily.tasks.find((task: { displayText: string }) =>
    task.displayText.includes(taskText)
  );
  expect(seededTask).toBeTruthy();

  await openSeededDay(page);
  await expect(page.locator("main").getByText(taskText, { exact: false }).first()).toBeVisible({
    timeout: 15_000,
  });
  await page.clock.runFor(1_000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(
    ({ task, path, date }) => {
      const ownerId = sessionStorage.getItem("farm_focus_tab_id") ?? "f1-tab-owner";
      const locator = {
        lineNumber: task.lineNumber,
        text: task.text,
        indent: task.indent,
        indentLevel: task.indentLevel,
        parentText: null,
        parentOccurrence: null,
        occurrence: 0,
        siblingCount: 1,
        taskId: task.taskId,
      };
      localStorage.setItem(
        "farm_focus_timer",
        JSON.stringify({
          version: 3,
          sessionId: crypto.randomUUID(),
          ownerId,
          date,
          path,
          task: locator,
          targetMode: "task",
          sessions: [{ taskLocator: locator, elapsedSeconds: 20, baseDurationSeconds: 0 }],
          activeSessionIndex: 0,
          segmentStartedAt: 0,
          segmentElapsedSeconds: 0,
          isPaused: true,
        })
      );
    },
    { task: seededTask!, path: seededDaily.path, date: today }
  );

  const nextPayload = readyPayload(nextDay, nextTask, "e".repeat(40));
  await page.route(new RegExp(`/api/daily\\?date=${nextDay}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(nextPayload),
    })
  );

  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.locator("main").getByText(nextTask, { exact: false }).first()).toBeVisible({
    timeout: 15_000,
  });
  const banner = page.getByRole("alert").filter({ hasText: `发现 ${today} 未保存的专注记录` });
  await expect(banner).toBeVisible();
  await banner.getByRole("button", { name: "丢弃" }).click();
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("farm_focus_timer")))
    .toBeNull();
  await expect(
    page.getByRole("alert").filter({ hasText: `发现 ${today} 未保存的专注记录` })
  ).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("main").getByText(nextTask, { exact: false }).first()).toBeVisible();
});

test("R1 旧日恢复提示继续原日期计时并保存原日", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const taskText = `actual-D-${suffix}`;
  const nextTask = `actual-D1-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  const seededDaily = await seedTask(page, today, taskText);
  const seededTask = seededDaily.tasks.find((task: { displayText: string }) =>
    task.displayText.includes(taskText)
  );
  expect(seededTask).toBeTruthy();

  await openSeededDay(page);
  await expect(page.locator("main").getByText(taskText, { exact: false }).first()).toBeVisible({
    timeout: 15_000,
  });
  await page.clock.runFor(1_000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(
    ({ task, path, date }) => {
      const ownerId = sessionStorage.getItem("farm_focus_tab_id") ?? "f1-tab-owner";
      const locator = {
        lineNumber: task.lineNumber,
        text: task.text,
        indent: task.indent,
        indentLevel: task.indentLevel,
        parentText: null,
        parentOccurrence: null,
        occurrence: 0,
        siblingCount: 1,
        taskId: task.taskId,
      };
      localStorage.setItem(
        "farm_focus_timer",
        JSON.stringify({
          version: 3,
          sessionId: crypto.randomUUID(),
          ownerId,
          date,
          path,
          task: locator,
          targetMode: "task",
          sessions: [{ taskLocator: locator, elapsedSeconds: 20, baseDurationSeconds: 0 }],
          activeSessionIndex: 0,
          segmentStartedAt: 0,
          segmentElapsedSeconds: 0,
          isPaused: true,
        })
      );
    },
    { task: seededTask!, path: seededDaily.path, date: today }
  );

  const dPayload = {
    ok: true,
    exists: true,
    path: seededDaily.path,
    sha: seededDaily.sha,
    content: seededDaily.content,
    tasks: seededDaily.tasks,
  };
  const nextPayload = readyPayload(nextDay, nextTask, "c".repeat(40));
  await page.route(/\/api\/daily\?date=/, (route) => {
    const date = new URL(route.request().url()).searchParams.get("date") ?? "";
    if (date === today) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(dPayload),
      });
    }
    if (date === nextDay) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(nextPayload),
      });
    }
    return route.continue();
  });

  const saves: Array<{
    targetDate: string;
    baseRevision: string;
    payload: { sessionId: string; sessions: { additionalSeconds: number }[] };
  }> = [];
  await page.route("**/api/operations", (route) => {
    const body = route.request().postDataJSON();
    expect(body.kind).toBe("saveFocusSession");
    saves.push(body);
    return route.fulfill({
      json: {
        ok: true,
        state: "committed",
        operationId: body.operationId,
        result: {
          path: dPayload.path,
          content: dPayload.content,
          sha: "d".repeat(40),
          sessionId: body.payload.sessionId,
        },
      },
    });
  });

  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.locator("main").getByText(nextTask, { exact: false }).first()).toBeVisible({
    timeout: 15_000,
  });
  const banner = page.getByRole("alert").filter({ hasText: `发现 ${today} 未保存的专注记录` });
  await expect(banner).toBeVisible();

  const id = await page.evaluate(() => {
    const raw = localStorage.getItem("farm_focus_timer");
    return raw ? (JSON.parse(raw) as { sessionId: string }).sessionId : null;
  });
  expect(id).toBeTruthy();
  await page.getByRole("button", { name: "继续原日期计时" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await page.clock.runFor(2_500);
  await page.getByRole("button", { name: "结束专注并保存" }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].targetDate).toBe(today);
  expect(saves[0].baseRevision).toBe(seededDaily.sha);
  expect(saves[0].payload.sessionId).toBe(id);
  expect(saves[0].payload.sessions[0].additionalSeconds).toBeGreaterThanOrEqual(22);
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("farm_focus_timer")))
    .toBeNull();
  await expect(page.locator("main").getByText(nextTask, { exact: false }).first()).toBeVisible();
  await expect(page.locator("main").getByText(taskText, { exact: false })).toHaveCount(0);
});
