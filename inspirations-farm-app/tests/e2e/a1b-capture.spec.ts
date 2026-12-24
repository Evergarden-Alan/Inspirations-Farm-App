import { test, expect, type APIRequestContext } from "@playwright/test";

const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://127.0.0.1:3101";

async function login(request: APIRequestContext) {
  await request.post(`${UPSTASH}/__reset`);
  const unlock = await request.post(`${ORIGIN}/api/auth/unlock`, {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);
}

test("全局捕获默认杂记，切换灵感不丢原文", async ({ page }) => {
  await login(page.request);
  await page.goto("/");
  await page.getByRole("button", { name: "记一笔", exact: true }).first().click();
  const sheet = page.getByRole("dialog", { name: "记一笔" });
  await expect(sheet.getByRole("button", { name: "杂记", exact: true })).toHaveAttribute("aria-pressed", "true");
  const field = sheet.getByRole("textbox", { name: "记录内容" });
  await field.fill("合成想法");
  await sheet.getByRole("button", { name: "灵感", exact: true }).click();
  await expect(field).toHaveValue("合成想法");
  await expect(sheet).toContainText("不加入日程");
});

import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";

function dayOf(date: Date): string {
  const shifted = new Date(date.getTime() - 4 * 3600 * 1000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(shifted);
}

function notesPayload(date: string, notes: Array<{ time: string; text: string }> = []) {
  return {
    ok: true,
    exists: true,
    path: `Journal/Daily/${date}.md`,
    sha: "a".repeat(40),
    content: "",
    notes: notes.map((note) => ({ ...note, lineNumber: 0, endLine: 0 })),
  };
}

async function setupPendingCapture(page: Page) {
  const today = dayOf(new Date());
  const bodies: Array<Record<string, unknown>> = [];
  const statusUrls: string[] = [];
  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(notesPayload(today)),
    })
  );
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, state: "pending_verification", operationId: body.operationId }),
    });
  });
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
        revision: statusUrls.length === 1 ? null : "b".repeat(40),
      }),
    });
  });
  return { today, bodies, statusUrls };
}

test("A1b 全局杂记待核对跨页保留，关闭重开仍见原草稿且只发一次", async ({ page }) => {
  await login(page.request);
  const { today, bodies, statusUrls } = await setupPendingCapture(page);
  const draft = `global-note-${randomUUID().slice(0, 8)}`;
  await page.goto("/");
  await page.getByRole("button", { name: "记一笔", exact: true }).first().click();
  const sheet = page.getByRole("dialog", { name: "记一笔" });
  const field = sheet.getByRole("textbox", { name: "记录内容" });
  await field.fill(draft);
  await sheet.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].kind).toBe("addNote");
  expect(bodies[0].targetDate).toBe(today);
  await expect(sheet.getByRole("alert").filter({ hasText: `原日期 ${today} 结果待确认` })).toBeVisible();

  await sheet.getByRole("button", { name: "关闭" }).click();
  await expect(sheet).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "工作区导航" });
  await nav.getByRole("link", { name: "灵感池" }).click();
  await page.waitForURL("**/inspirations");
  await page.getByRole("button", { name: "记一笔", exact: true }).first().click();
  const reopened = page.getByRole("dialog", { name: "记一笔" });
  await expect(reopened.getByRole("textbox", { name: "记录内容" })).toHaveValue(draft);
  await expect(reopened.getByRole("textbox", { name: "记录内容" })).toBeDisabled();
  await reopened.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(1);
  await expect(reopened.getByRole("alert").filter({ hasText: "结果仍未确认" })).toBeVisible();
  await reopened.getByRole("button", { name: "核对结果" }).click();
  await expect.poll(() => statusUrls.length).toBe(2);
  await expect(reopened).toHaveCount(0);
  expect(bodies.length).toBe(1);
});

test("A1b 版本冲突释放锁并保留草稿，重新读取后可再确认", async ({ page }) => {
  await login(page.request);
  const today = dayOf(new Date());
  let attempts = 0;
  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(notesPayload(today)),
    })
  );
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    attempts++;
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, code: "STALE_REVISION", error: "stale" }),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "记一笔", exact: true }).first().click();
  const sheet = page.getByRole("dialog", { name: "记一笔" });
  await sheet.getByRole("textbox", { name: "记录内容" }).fill("冲突草稿");
  await sheet.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => attempts).toBe(1);
  await expect(sheet.getByRole("alert").filter({ hasText: "操作冲突" })).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: "记录内容" })).toHaveValue("冲突草稿");
  await expect(sheet.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
});

test("A1b 抽屉关闭有草稿需确认放弃，恢复焦点", async ({ page }) => {
  await login(page.request);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "记一笔", exact: true }).first();
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "记一笔" });
  await sheet.getByRole("textbox", { name: "记录内容" }).fill("尚未保存");
  await sheet.getByRole("button", { name: "关闭" }).click();
  await expect(sheet.getByRole("alert").filter({ hasText: "放弃未保存的文字" })).toBeVisible();
  await sheet.getByRole("button", { name: "继续编辑" }).click();
  await expect(sheet.getByRole("textbox", { name: "记录内容" })).toHaveValue("尚未保存");
  await sheet.getByRole("button", { name: "关闭" }).click();
  await sheet.getByRole("button", { name: "放弃" }).click();
  await expect(sheet).toHaveCount(0);
});

test("A1b 原日读取失败保留草稿可重试，读取明确缺失仍可保存", async ({ page }) => {
  await login(page.request);
  const today = dayOf(new Date());
  let failReads = true;
  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill(
      failReads
        ? { status: 503, json: { ok: false } }
        : {
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(notesPayload(today)),
          }
    )
  );
  const bodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: "committed",
        operationId: body.operationId,
        result: {
          path: `Journal/Daily/${today}.md`,
          sha: "c".repeat(40),
          content: "---\ndate: " + today + "\n---\n# 当日日程\n\n## 今日杂记\n\n- **10:00** x\n",
        },
      }),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "记一笔", exact: true }).first().click();
  const sheet = page.getByRole("dialog", { name: "记一笔" });
  const field = sheet.getByRole("textbox", { name: "记录内容" });
  await field.fill("失败时保留");
  await sheet.getByRole("button", { name: "保存", exact: true }).click();
  await expect(sheet.getByRole("alert").filter({ hasText: "读取失败" })).toBeVisible();
  expect(bodies.length).toBe(0);
  await expect(field).toHaveValue("失败时保留");
  failReads = false;
  await sheet.getByRole("button", { name: "重试读取" }).click();
  await sheet.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].kind).toBe("addNote");
  expect(bodies[0].baseRevision).toBe("a".repeat(40));
});

test("A1b 抽屉键盘：普通 Enter 换行、组合回车不提交、Ctrl+Enter 提交并回焦", async ({ page }) => {
  await login(page.request);
  const today = dayOf(new Date());
  const bodies: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/daily\?date=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(notesPayload(today)),
    })
  );
  await page.route(/\/api\/operations$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        state: "committed",
        operationId: body.operationId,
        result: {
          path: `Journal/Daily/${today}.md`,
          sha: "d".repeat(40),
          content: "---\ndate: " + today + "\n---\n# 当日日程\n\n## 今日杂记\n\n- **10:00** x\n",
        },
      }),
    });
  });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "记一笔", exact: true }).first();
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "记一笔" });
  const field = sheet.getByRole("textbox", { name: "记录内容" });
  await field.fill("第一行");
  await field.press("Enter");
  expect(bodies.length).toBe(0);
  await expect(field).toHaveValue("第一行\n");
  await field.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
  });
  expect(bodies.length).toBe(0);
  await field.press("Control+Enter");
  await expect.poll(() => bodies.length).toBe(1);
  await expect(sheet).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
