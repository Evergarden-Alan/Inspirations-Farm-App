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

async function login(request: APIRequestContext) {
  await request.post(`${UPSTASH}/__reset`);
  const unlock = await request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
}

function dailyNotesPayload(date: string, notes: Array<{ time: string; text: string }>, sha = "a".repeat(40)) {
  return {
    ok: true,
    exists: true,
    path: `Journal/Daily/${date}.md`,
    sha,
    content: "",
    notes: notes.map((note) => ({ ...note, lineNumber: 0, endLine: 0 })),
  };
}

test("R3 杂记待核对绑定原 ID 与草稿，确认后刷新原日期", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const draft = `pending-note-${suffix}`;
  const savedNote = `saved-note-${suffix}`;
  const initialNote = `initial-note-${suffix}`;

  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  await login(page.request);

  let dailyPayload = dailyNotesPayload(today, [{ time: "09:00", text: initialNote }]);
  const dailyFetches: string[] = [];
  await page.route(/\/api\/daily\?date=/, (route) => {
    const date = new URL(route.request().url()).searchParams.get("date") ?? "";
    dailyFetches.push(date);
    if (date === today) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(dailyPayload),
      });
    }
    return route.continue();
  });

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        state: "pending_verification",
        operationId: body.operationId,
      }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const attempt = statusUrls.length;
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: attempt === 1 ? "pending_verification" : "committed",
        operationId,
        revision: attempt === 1 ? null : "b".repeat(40),
      }),
    });
  });

  await page.goto("/jottings");
  const textarea = page.getByPlaceholder(/记一笔杂记/);
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  await textarea.fill(draft);

  await textarea.press("Enter");
  await expect.poll(() => operationBodies.length).toBe(1);
  const notice = page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` });
  await expect(notice).toBeVisible();
  await expect(textarea).toHaveValue(draft);
  await expect(textarea).toBeDisabled();
  expect(operationBodies[0].kind).toBe("addNote");
  expect(operationBodies[0].targetDate).toBe(today);
  expect(operationBodies[0].operationId).toBeTruthy();
  expect(await notice.getAttribute("data-operation-id")).toBe(operationBodies[0].operationId);

  await textarea.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(page.getByText("结果仍未确认，请稍后重新核对")).toBeVisible();
  await expect(notice).toBeVisible();
  expect(operationBodies.length).toBe(1);

  dailyPayload = dailyNotesPayload(today, [
    { time: "09:00", text: initialNote },
    { time: "10:00", text: savedNote },
  ]);
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(2);
  await expect(notice).toHaveCount(0);
  await expect(textarea).toHaveValue("");
  await expect(page.getByText(savedNote, { exact: false })).toBeVisible({ timeout: 15_000 });
  expect(statusUrls[0]).toBe(statusUrls[1]);
  expect(statusUrls[0]).toContain(String(operationBodies[0].operationId));
  expect(dailyFetches.filter((date) => date === today).length).toBeGreaterThanOrEqual(2);
});

test("R3 杂记断连保留原 ID 与草稿且不自动重发", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const draft = `offline-note-${suffix}`;

  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  await login(page.request);

  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dailyNotesPayload(today, [])),
    })
  );
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    operationBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.abort("failed");
  });
  await page.route(/\/api\/operations\/[^/]+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId: "x", revision: "c".repeat(40) }),
    })
  );

  await page.goto("/jottings");
  const textarea = page.getByPlaceholder(/记一笔杂记/);
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  await textarea.fill(draft);
  await textarea.press("Enter");
  await expect.poll(() => operationBodies.length).toBe(1);

  const notice = page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` });
  await expect(notice).toBeVisible();
  await expect(textarea).toHaveValue(draft);
  expect(operationBodies[0].operationId).toBeTruthy();
  expect(await notice.getAttribute("data-operation-id")).toBe(operationBodies[0].operationId);

  await textarea.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);
});

test("R3 杂记待核对跨日保留原日期且不覆盖新日草稿", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const draftD = `draft-D-${suffix}`;
  const draftD1 = `draft-D1-${suffix}`;
  const noteD = `note-D-${suffix}`;
  const noteD1 = `note-D1-${suffix}`;

  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  await login(page.request);

  const dailyFetches: string[] = [];
  await page.route(/\/api\/daily\?date=/, (route) => {
    const date = new URL(route.request().url()).searchParams.get("date") ?? "";
    dailyFetches.push(date);
    if (date === today) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(dailyNotesPayload(today, [{ time: "09:00", text: noteD }])),
      });
    }
    if (date === nextDay) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(dailyNotesPayload(nextDay, [{ time: "09:00", text: noteD1 }], "e".repeat(40))),
      });
    }
    return route.continue();
  });

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: body.operationId }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId, revision: "f".repeat(40) }),
    });
  });

  await page.goto("/jottings");
  const textarea = page.getByPlaceholder(/记一笔杂记/);
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  await textarea.fill(draftD);
  await textarea.press("Enter");
  await expect.poll(() => operationBodies.length).toBe(1);
  const notice = page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` });
  await expect(notice).toBeVisible();

  await page.clock.runFor(40_000);
  await page
    .getByRole("status")
    .getByRole("button", { name: `切换到 ${nextDay}` })
    .click();
  await expect(page.getByText(noteD1, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(notice).toBeVisible();
  await expect(textarea).toHaveValue("");
  await textarea.fill(draftD1);
  expect(
    await page.evaluate((date) => localStorage.getItem(`farm_draft:jottings-note:${date}`), today)
  ).toBe(draftD);

  const fetchesBeforeVerify = dailyFetches.filter((date) => date === today).length;
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(notice).toHaveCount(0);
  await expect(page.getByText(noteD1, { exact: false }).first()).toBeVisible();
  await expect(page.getByText(noteD, { exact: false })).toHaveCount(0);
  await expect(textarea).toHaveValue(draftD1);
  expect(
    await page.evaluate((date) => localStorage.getItem(`farm_draft:jottings-note:${date}`), today)
  ).toBeNull();
  expect(dailyFetches.filter((date) => date === today).length).toBe(fetchesBeforeVerify);
});

test("R3 图片附加待核对保留目标且不重复上传", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const noteText = `image-note-${suffix}`;
  const savedNote = `image-saved-${suffix}`;

  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  await login(page.request);

  let dailyPayload = dailyNotesPayload(today, [{ time: "09:00", text: noteText }]);
  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dailyPayload),
    })
  );

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        state: "pending_verification",
        operationId: body.operationId,
      }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId, revision: "d".repeat(40) }),
    });
  });

  await page.goto("/jottings");
  await expect(page.getByText(noteText, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  const attachButton = page.getByRole("button", { name: "给这条杂记附加图片" });
  const chooserPromise = page.waitForEvent("filechooser");
  await attachButton.click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "tiny.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n0kAAAAASUVORK5CYII=",
      "base64"
    ),
  });

  await expect.poll(() => operationBodies.length).toBe(1);
  const notice = page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` });
  await expect(notice).toBeVisible();
  const noticeId = await notice.getAttribute("data-operation-id");
  expect(operationBodies[0].kind).toBe("attachImage");
  expect(operationBodies[0].operationId).toBe(noticeId);
  expect(operationBodies[0].targetDate).toBe(today);
  const pendingAttachButton = page.getByRole("button", {
    name: "结果待核对，暂不能重复附加图片",
  });
  await expect(pendingAttachButton).toBeDisabled();
  await pendingAttachButton.evaluate((element) => (element as HTMLElement).click());
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  dailyPayload = dailyNotesPayload(today, [
    { time: "09:00", text: `${noteText} ![](attachments/tiny.png)` },
    { time: "10:00", text: savedNote },
  ]);
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(notice).toHaveCount(0);
  await expect(page.getByText(savedNote, { exact: false })).toBeVisible({ timeout: 15_000 });
  expect(operationBodies.length).toBe(1);
});

test("R3 灵感快速捕获待核对保留草稿且重复提交不换 ID", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const draft = `quick-idea-${suffix}`;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  await login(page.request);

  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dailyNotesPayload(today, [])),
    })
  );

  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        state: "pending_verification",
        operationId: body.operationId,
      }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const attempt = statusUrls.length;
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: attempt === 1 ? "pending_verification" : "committed",
        operationId,
        revision: attempt === 1 ? null : "e".repeat(40),
      }),
    });
  });

  await page.goto("/jottings");
  const fab = page.getByRole("button", { name: "记一笔" });
  await expect(fab).toBeVisible({ timeout: 15_000 });
  await fab.click();
  const drawer = page.getByRole("dialog", { name: "记一笔" });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "灵感", exact: true }).click();
  const textarea = drawer.getByRole("textbox", { name: "记录内容" });
  await textarea.fill(draft);
  await drawer.getByRole("button", { name: "种下灵感" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);

  const notice = drawer.getByRole("alert").filter({ hasText: "结果待确认" });
  await expect(notice).toBeVisible();
  await expect(textarea).toHaveValue(draft);
  await expect(textarea).toBeDisabled();
  expect(operationBodies[0].kind).toBe("createInspiration");
  expect(operationBodies[0].operationId).toBeTruthy();
  expect(await notice.getAttribute("data-operation-id")).toBe(operationBodies[0].operationId);

  await textarea.evaluate((element) => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })
    );
  });
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(drawer.getByText("结果仍未确认，请稍后重新核对")).toBeVisible();
  await expect(notice).toBeVisible();

  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(2);
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(statusUrls[0]).toBe(statusUrls[1]);
  expect(statusUrls[0]).toContain(String(operationBodies[0].operationId));
  expect(operationBodies.length).toBe(1);
});

async function seedInspiration(request: APIRequestContext, content: string) {
  const created = await request.post(`${ORIGIN}/api/operations`, {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "createInspiration",
      targetDate: null,
      targetId: null,
      baseRevision: null,
      payload: { content, priority: "p2", tags: [] },
    },
  });
  expect(created.status()).toBe(200);
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const res = await request.get(`${ORIGIN}/api/github`);
    const data = await res.json();
    const item = (data.items as Array<Record<string, unknown>>).find(
      (candidate) =>
        String(candidate.title ?? "").includes(content) ||
        String(candidate.content ?? "").includes(content)
    );
    if (item) return item;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("seedInspiration did not become readable");
}

test("R3 灵感页创建待核对保留草稿且确认后刷新", async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8);
  const draft = `feed-plant-${suffix}`;

  await login(page.request);
  const listRequests: string[] = [];
  let listPayload: Record<string, unknown> = { ok: true, items: [] };
  await page.route(/\/api\/github$/, (route) => {
    listRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(listPayload),
    });
  });
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: body.operationId }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: statusUrls.length === 1 ? "pending_verification" : "committed",
        operationId,
        revision: statusUrls.length === 1 ? null : "e".repeat(40),
      }),
    });
  });

  await page.goto("/inspirations");
  const textarea = page.getByPlaceholder("此刻有什么灵感...");
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  await textarea.fill(draft);
  await page.getByRole("button", { name: "种下灵感" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  const notice = page.getByRole("alert").filter({ hasText: "结果待确认" });
  await expect(notice).toBeVisible();
  await expect(textarea).toHaveValue(draft);
  await expect(textarea).toBeDisabled();
  expect(operationBodies[0].kind).toBe("createInspiration");
  expect(await notice.getAttribute("data-operation-id")).toBe(operationBodies[0].operationId);

  await textarea.evaluate((element) => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })
    );
  });
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(notice).toBeVisible();
  await expect(page.getByText("结果仍未确认，请稍后重新核对")).toBeVisible();

  listPayload = { ok: true, items: [] };
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(2);
  await expect(notice).toHaveCount(0);
  await expect(textarea).toHaveValue("");
  await expect.poll(() => listRequests.length).toBeGreaterThanOrEqual(1);
  expect(statusUrls[0]).toBe(statusUrls[1]);
  expect(operationBodies.length).toBe(1);
});

test("R3 灵感追加待核对保留草稿且确认后刷新补丁", async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8);
  const seedText = `feed-append-${suffix}`;
  const appendText = `append-draft-${suffix}`;
  await login(page.request);
  const seeded = await seedInspiration(page.request, seedText);

  let listPayload = { ok: true, items: [seeded] };
  const listRequests: string[] = [];
  await page.route(/\/api\/github$/, (route) => {
    listRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(listPayload),
    });
  });
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: body.operationId }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId, revision: "d".repeat(40) }),
    });
  });

  await page.goto("/inspirations");
  const card = page.locator(".farm-seed-card").filter({ hasText: seedText }).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.hover();
  await card.getByTitle("追加记录").click();
  const appendBox = card.getByPlaceholder("补充一下这个想法...");
  await expect(appendBox).toBeVisible();
  await appendBox.fill(appendText);
  await card.getByRole("button", { name: "发送" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);

  const notice = page.getByRole("alert").filter({ hasText: "结果待确认" });
  await expect(notice).toBeVisible();
  await expect(appendBox).toHaveValue(appendText);
  await expect(appendBox).toBeDisabled();
  expect(operationBodies[0].kind).toBe("appendInspirationPatch");
  expect(operationBodies[0].targetId).toBe(seeded.id);
  expect(await notice.getAttribute("data-operation-id")).toBe(operationBodies[0].operationId);

  await appendBox.evaluate((element) => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })
    );
  });
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  listPayload = {
    ok: true,
    items: [{ ...seeded, patches: [{ time: "2026-12-24 10:00", content: appendText }] }],
  };
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(notice).toHaveCount(0);
  await expect(page.getByText("1条更新", { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(card.getByPlaceholder("补充一下这个想法...")).toHaveCount(0);
  expect(listRequests.length).toBeGreaterThanOrEqual(1);
  expect(operationBodies.length).toBe(1);
});

test("R3 灵感完成待核对保留条目且确认后刷新列表", async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8);
  const seedText = `feed-complete-${suffix}`;
  await login(page.request);
  const seeded = await seedInspiration(page.request, seedText);

  let listPayload = { ok: true, items: [seeded] };
  await page.route(/\/api\/github$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(listPayload),
    })
  );
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: body.operationId }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId, revision: "c".repeat(40) }),
    });
  });

  await page.goto("/inspirations");
  const card = page.locator(".farm-seed-card").filter({ hasText: seedText }).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.hover();
  await card.getByTitle("完成").click();
  await expect.poll(() => operationBodies.length).toBe(1);
  const notice = page.getByRole("alert").filter({ hasText: "结果待确认" });
  await expect(notice).toBeVisible();
  await expect(card).toBeVisible();
  expect(operationBodies[0].kind).toBe("setInspirationStatus");
  expect(operationBodies[0].targetId).toBe(seeded.id);
  await expect(card.getByTitle("完成")).toBeDisabled();

  await card.getByTitle("完成").evaluate((element) => (element as HTMLElement).click());
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  listPayload = { ok: true, items: [] };
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(notice).toHaveCount(0);
  await expect(card).toHaveCount(0);
  expect(operationBodies.length).toBe(1);
});

test("R3 推送灵感待核对保留原目标日期且确认后刷新该日", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const suffix = randomUUID().slice(0, 8);
  const seedText = `feed-push-${suffix}`;
  await login(page.request);
  const seeded = await seedInspiration(page.request, seedText);

  const dailyPayload = {
    ok: true,
    exists: true,
    path: `Journal/Daily/${today}.md`,
    sha: "a".repeat(40),
    content: "---\ndate: " + today + "\n---\n# 当日日程\n\n",
  };
  const dailyRequests: string[] = [];
  await page.route(/\/api\/daily\?date=/, (route) => {
    const date = new URL(route.request().url()).searchParams.get("date") ?? "";
    dailyRequests.push(date);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dailyPayload),
    });
  });
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: body.operationId }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId, revision: "f".repeat(40) }),
    });
  });

  await page.goto("/inspirations");
  const card = page.locator(".farm-seed-card").filter({ hasText: seedText }).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.hover();
  await card.getByTitle("推送到今日").click();
  await expect.poll(() => operationBodies.length).toBe(1);
  const notice = page.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` });
  await expect(notice).toBeVisible();
  expect(operationBodies[0].kind).toBe("pushIdeaToDaily");
  expect(operationBodies[0].targetDate).toBe(today);
  expect(operationBodies[0].targetId).toBe(seeded.id);
  expect(operationBodies[0].baseRevision).toBe("a".repeat(40));
  expect(await notice.getAttribute("data-operation-id")).toBe(operationBodies[0].operationId);
  await expect(card.getByTitle("推送到今日")).toBeDisabled();
  await card.getByTitle("推送到今日").evaluate((element) => (element as HTMLElement).click());
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  const beforeVerify = dailyRequests.length;
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(notice).toHaveCount(0);
  await expect.poll(() => dailyRequests.length).toBeGreaterThanOrEqual(beforeVerify + 1);
  expect(operationBodies.length).toBe(1);
});

test("R3 永久删除待核对保留条目且确认后刷新列表", async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8);
  const seedText = `feed-delete-${suffix}`;
  await login(page.request);
  const seeded = await seedInspiration(page.request, seedText);

  let listPayload = { ok: true, items: [seeded] };
  await page.route(/\/api\/github$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(listPayload),
    })
  );
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    operationBodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: body.operationId }),
    });
  });
  const statusUrls: string[] = [];
  await page.route(/\/api\/operations\/[^/]+$/, (route) => {
    statusUrls.push(route.request().url());
    const operationId = statusUrls[statusUrls.length - 1].split("/").pop() ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, state: "committed", operationId, revision: "b".repeat(40) }),
    });
  });

  await page.goto("/inspirations");
  const card = page.locator(".farm-seed-card").filter({ hasText: seedText }).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.hover();
  await card.getByTitle("更多操作").click();
  await page.getByRole("menuitem", { name: "永久删除…" }).click();
  const confirmDialog = page.getByRole("dialog", { name: "确认永久删除" });
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole("button", { name: "确认永久删除" }).click();
  await expect.poll(() => operationBodies.length).toBe(1);
  const notice = page.getByRole("alert").filter({ hasText: "结果待确认" });
  await expect(notice).toBeVisible();
  await expect(card).toBeVisible();
  await expect(confirmDialog).toHaveCount(0);
  expect(operationBodies[0].kind).toBe("deleteInspiration");
  expect(operationBodies[0].targetId).toBe(seeded.id);
  await expect(card.getByTitle("更多操作")).toBeDisabled();
  await card.getByTitle("更多操作").evaluate((element) => (element as HTMLElement).click());
  await page.waitForTimeout(100);
  expect(operationBodies.length).toBe(1);

  listPayload = { ok: true, items: [] };
  await notice.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(notice).toHaveCount(0);
  await expect(card).toHaveCount(0);
  expect(operationBodies.length).toBe(1);
});

test("R3 推送前读取日记失败不发起写操作且不产生未决记录", async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8);
  const seedText = `feed-push-prefetch-${suffix}`;
  await login(page.request);
  await seedInspiration(page.request, seedText);

  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "503" }),
    })
  );
  const operationBodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    operationBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: randomUUID() }),
    });
  });

  await page.goto("/inspirations");
  const card = page.locator(".farm-seed-card").filter({ hasText: seedText }).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.hover();
  await card.getByTitle("推送到今日").click();
  await expect(page.getByRole("alert").filter({ hasText: "读取今日日程失败" })).toBeVisible({
    timeout: 15_000,
  });
  expect(operationBodies.length).toBe(0);
  await expect(page.getByRole("alert").filter({ hasText: "结果待确认" })).toHaveCount(0);
  await expect(card.getByTitle("推送到今日")).toBeEnabled();
});

test("N1 同文档离开再返回，保留原意图和锁", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const day = logicalDate(new Date());
  await page.clock.install({ time: new Date(`${day}T10:00:00+08:00`) });
  await login(page.request);
  const ids: string[] = [];
  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(dailyNotesPayload(day, [])),
    })
  );
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const { operationId } = route.request().postDataJSON() as { operationId: string };
    ids.push(operationId);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId }),
    });
  });
  await page.goto("/jottings");
  await page.evaluate(() => {
    document.documentElement.dataset.sameDoc = "yes";
  });
  const draft = page.getByPlaceholder(/记一笔杂记/);
  await expect(draft).toBeEnabled();
  await draft.fill("原文 A");
  await draft.press("Enter");
  await expect.poll(() => ids.length).toBe(1);
  await expect(draft).toBeDisabled();
  const nav = page.getByRole("navigation", { name: "主导航" });
  await nav.getByRole("link", { name: "今日" }).click();
  await page.waitForURL("**/");
  await nav.getByRole("link", { name: "杂记" }).click();
  await page.waitForURL("**/jottings");
  await expect(page.locator("html")).toHaveAttribute("data-same-doc", "yes");
  await expect(page.locator(`[data-operation-id="${ids[0]}"]`)).toHaveCount(1);
  await expect(draft).toHaveValue("原文 A");
  await expect(draft).toBeDisabled();
  await draft.evaluate((el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(ids).toHaveLength(1);
});

test("N2 预读 503 不是 missing，按钮和回车零写入", async ({ page }) => {
  await login(page.request);
  let writes = 0;
  await page.route(/\/api\/operations$/, (route) => {
    writes++;
    return route.fulfill({ status: 400, json: { ok: false } });
  });
  await page.route(/\/api\/daily\?date=/, (route) => route.fulfill({ status: 503, json: { ok: false } }));
  await page.goto("/jottings");
  const draft = page.getByPlaceholder(/记一笔杂记/);
  await expect(page.getByRole("alert").filter({ hasText: /读取失败/ })).toBeVisible();
  await expect(draft).toBeEnabled();
  await draft.fill("不要误写");
  await draft.press("Enter");
  await expect(page.getByRole("button", { name: "保存杂记", exact: true })).toBeDisabled();
  await expect(page.locator("[data-operation-id]")).toHaveCount(0);
  expect(writes).toBe(0);
});
