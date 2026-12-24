import { randomUUID } from "node:crypto";
import { test, expect, type Page, type APIRequestContext } from "@playwright/test";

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

function readyDaily(date: string, taskTexts: string[], priorities: string[] = []) {
  const lines = taskTexts.map((text, index) => {
    const priority = priorities[index] && priorities[index] !== "p2" ? ` #${priorities[index]}` : "";
    return `- [ ] ${text}${priority} ^if-${randomUUID()}`;
  });
  const content = [
    "---",
    `date: ${date}`,
    "---",
    "# 近期计划",
    "",
    "---",
    "",
    "# 当日日程",
    "",
    ...lines,
    "",
    "---",
    "",
    "# 本日总结",
    "## 今日杂记",
    "",
  ].join("\n");
  return {
    ok: true,
    exists: true,
    path: `Journal/Daily/${date}.md`,
    sha: "a".repeat(40),
    content,
    notes: [],
  };
}

async function installDaily(page: Page, date: string, taskTexts: string[], priorities: string[] = []) {
  const payload = readyDaily(date, taskTexts, priorities);
  await page.route(/\/api\/daily\?date=/, (route) => {
    const requested = new URL(route.request().url()).searchParams.get("date") ?? "";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(requested === date ? payload : { ok: true, exists: false }),
    });
  });
  return payload;
}

async function pointFor(page: Page, selector: ReturnType<Page["locator"]>) {
  return selector.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return {
      x,
      y,
      inside: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
      width: rect.width,
      height: rect.height,
      ok: Boolean(hit && el.contains(hit)),
    };
  });
}

test.describe("M01 移动端外观设置弹层", () => {
  for (const [width, height] of [
    [320, 740],
    [360, 800],
    [390, 844],
    [412, 915],
  ] as const) {
    test(`M01 ${width}x${height} 外观弹层在可视区内且可实际点击`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height });
      await page.clock.install({ time: new Date("2026-12-24T10:00:00+08:00") });
      await login(page.request);
      await installDaily(page, "2026-12-24", []);
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "灵感农场" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("button", { name: "浅色模式" })).toBeHidden();
      const trigger = page.getByRole("button", { name: /外观与定时切换/ });
      const triggerBox = await trigger.boundingBox();
      expect(triggerBox?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(triggerBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "外观与定时切换" });
      await expect(dialog).toBeVisible();
      const rect = await dialog.boundingBox();
      expect(rect).not.toBeNull();
      expect(rect!.y).toBeGreaterThanOrEqual(0);
      expect(rect!.y + rect!.height).toBeLessThanOrEqual(height + 0.5);
      expect(rect!.x).toBeGreaterThanOrEqual(0);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(width + 0.5);

      const close = dialog.getByRole("button", { name: "关闭外观设置" });
      const closePoint = await pointFor(page, close);
      expect(closePoint.ok).toBe(true);
      expect(closePoint.width).toBeGreaterThanOrEqual(44);
      expect(closePoint.height).toBeGreaterThanOrEqual(44);
      await page.mouse.click(closePoint.x, closePoint.y);
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();

      await trigger.click();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();

      await trigger.click();
      const inputs = dialog.locator('input[type="time"]');
      await inputs.nth(0).fill("09:00");
      await inputs.nth(1).fill("11:00");
      await dialog.getByRole("button", { name: "应用时段并切至自动" }).click();
      await expect(dialog).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem("farm:theme-hours:v1"))).toBe(
        JSON.stringify({ start: 540, end: 660 })
      );
    });
  }
});

test.describe("M02 快速捕获不遮挡任务操作", () => {
  for (const count of [0, 1, 3, 18] as const) {
    for (const scroll of ["top", "bottom"] as const) {
      if (count === 0 && scroll === "bottom") continue;
      test(`M02 ${count} 个任务/${scroll} 命中新增与捕获`, async ({ page }) => {
        test.setTimeout(60_000);
        const today = logicalDate(new Date());
        await page.setViewportSize({ width: 390, height: 844 });
        await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
        await login(page.request);
        const tasks = Array.from({ length: count }, (_, index) => `M02 任务 ${index + 1}`);
        const priorities = tasks.map((_, index) => (index === 0 ? "p1" : "p2"));
        const payload = await installDaily(page, today, tasks, priorities);
        const operationBodies: Array<Record<string, unknown>> = [];
        const createdIds: string[] = [];
        await page.route(/\/api\/operations$/, (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const body = route.request().postDataJSON() as Record<string, unknown>;
          operationBodies.push(body);
          const text = (body.payload as { text?: string }).text ?? "";
          const taskId = randomUUID();
          createdIds.push(taskId);
          const line = `- [ ] ${text} ^if-${taskId}`;
          const marker = "# 当日日程\n\n";
          const at = payload.content.indexOf(marker);
          if (at < 0) throw new Error("missing schedule marker");
          const updated = payload.content.slice(0, at + marker.length) + line + "\n" + payload.content.slice(at + marker.length);
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              state: "committed",
              operationId: body.operationId,
              result: {
                path: payload.path,
                content: updated,
                sha: "b".repeat(40),
                taskId,
              },
            }),
          });
        });

        await page.goto("/");
        await page.waitForTimeout(200);
        await page.evaluate((detail) => {
          window.dispatchEvent(new CustomEvent("daily:updated", { detail }));
        }, { sourceId: "m02-synthetic", date: today, path: payload.path, sha: payload.sha, content: payload.content });
        await expect(page.getByText(tasks[0] ?? "今天想完成", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
        if (scroll === "bottom") {
          await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
          await page.waitForTimeout(100);
        }
        if (count >= 18) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForTimeout(150);
        }
        if (count > 0) {
          const menu = page.getByRole("button", { name: `「${tasks[0]}」的更多操作` }).first();
          await menu.scrollIntoViewIfNeeded();
          await page.waitForTimeout(100);
          const menuPoint = await pointFor(page, menu);
          expect(menuPoint.inside).toBe(true);
          expect(menuPoint.ok).toBe(true);
          expect(menuPoint.width).toBeGreaterThanOrEqual(44);
          expect(menuPoint.height).toBeGreaterThanOrEqual(44);
        }
        if (count >= 18) {
          await page.evaluate(() => {
            const input = document.querySelector('input[placeholder="添加任务..."]');
            input?.scrollIntoView({ block: "center" });
          });
          await page.waitForTimeout(150);
        }
        const add = page.getByRole("button", { name: "添加新任务", exact: true });
        await page.getByPlaceholder("添加任务...").fill(`新增 ${count}-${scroll}`);
        await page.waitForTimeout(150);
        const addPoint = await pointFor(page, add);
        expect(addPoint.inside).toBe(true);
        expect(addPoint.ok).toBe(true);
        const capture = page.getByRole("button", { name: "记一笔", exact: true }).first();
        const capturePoint = await pointFor(page, capture);
        expect(capturePoint.ok).toBe(true);
        expect(capturePoint.width).toBeGreaterThanOrEqual(44);
        expect(capturePoint.height).toBeGreaterThanOrEqual(44);
        await page.mouse.click(addPoint.x, addPoint.y);
        await expect(page.getByRole("dialog", { name: "记一笔" })).toHaveCount(0);
        await expect.poll(() => operationBodies.length).toBe(1);
        expect(operationBodies[0].kind).toBe("addTask");
        expect(operationBodies[0].targetDate).toBe(today);
        await expect(page.getByText(`新增 ${count}-${scroll}`, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText(`0 / ${count + 1}`)).toBeVisible();
        expect(createdIds).toHaveLength(1);
        await page.mouse.click(capturePoint.x, capturePoint.y);
        await expect(page.getByRole("dialog", { name: "记一笔" })).toBeVisible();
        expect(operationBodies.length).toBe(1);
      });
    }
  }
});

test("M03 04:00 后未切换时不推荐旧日任务，切换后推荐新日", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const oldTask = `old-day-${suffix}`;
  const newTask = `new-day-${suffix}`;
  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  await login(page.request);
  const oldPayload = readyDaily(today, [oldTask], ["p1"]);
  const newPayload = readyDaily(nextDay, [newTask], ["p1"]);
  await page.route(/\/api\/daily\?date=/, (route) => {
    const requested = new URL(route.request().url()).searchParams.get("date") ?? "";
    if (requested === today) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(oldPayload) });
    }
    if (requested === nextDay) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(newPayload) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, exists: false }) });
  });

  await page.goto("/");
  await page.waitForTimeout(200);
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("daily:updated", { detail }));
  }, { sourceId: "m03-synthetic", date: today, path: oldPayload.path, sha: oldPayload.sha, content: oldPayload.content });
  await expect(page.locator("main").getByText(oldTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.clock.runFor(40_000);
  await expect(page.getByRole("status")).toContainText("新的一天已开始");
  const nextCard = page.locator(".farm-next-action");
  await expect(nextCard).toContainText(today);
  await expect(nextCard).toContainText("切换到");
  await expect(nextCard).not.toContainText("今天优先级");
  await expect(nextCard.getByRole("button", { name: "开始专注" })).toHaveCount(0);
  await expect(page.locator("main").getByText(oldTask, { exact: false }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.sameDoc ?? "")).toBe("");

  await nextCard.getByRole("button", { name: `切换到 ${nextDay}` }).click();
  await expect(page.getByText(nextDay).first()).toBeVisible({ timeout: 15_000 });
  await expect(nextCard).toContainText(newTask);
  await expect(nextCard.getByRole("button", { name: "开始专注" })).toBeVisible();
  await expect(page.locator("main").getByText(oldTask, { exact: false })).toHaveCount(0);
});

test("M03 未切换与 503 失败状态可区分", async ({ page }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const nextDay = addDays(today, 1);
  const suffix = randomUUID().slice(0, 8);
  const oldTask = `old-day-${suffix}`;
  await page.clock.install({ time: new Date(`${nextDay}T03:59:35+08:00`) });
  await login(page.request);
  const oldPayload = readyDaily(today, [oldTask], ["p1"]);
  await page.route(/\/api\/daily\?date=/, (route) => {
    const requested = new URL(route.request().url()).searchParams.get("date") ?? "";
    if (requested === today) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(oldPayload) });
    }
    return route.fulfill({ status: 503, json: { ok: false, error: "503" } });
  });
  await page.goto("/");
  await page.waitForTimeout(200);
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("daily:updated", { detail }));
  }, { sourceId: "m03b-synthetic", date: today, path: oldPayload.path, sha: oldPayload.sha, content: oldPayload.content });
  await expect(page.locator("main").getByText(oldTask, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.clock.runFor(40_000);
  await page.getByRole("status").getByRole("button", { name: `切换到 ${nextDay}` }).click();
  await expect(page.getByText("读取失败", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main").getByText(oldTask, { exact: false })).toHaveCount(0);
  await expect(page.locator(".farm-next-action")).toHaveCount(0);
});

test("M04 跨标签修改时段后自动模式即时重算，手动模式不被覆盖", async ({ context }) => {
  test.setTimeout(120_000);
  const today = logicalDate(new Date());
  const page1 = await context.newPage();
  const page2 = await context.newPage();
  for (const page of [page1, page2]) {
    await page.clock.install({ time: new Date(`${today}T22:00:00+08:00`) });
    await page.route(/\/api\/daily\?date=/, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(readyDaily(today, [])) })
    );
  }
  await login(page1.request);
  await page1.goto("/");
  await page2.goto("/");
  await expect(page1.locator("html")).toHaveClass(/dark/);
  await page2.evaluate(() => localStorage.setItem("farm:theme-hours:v1", JSON.stringify({ start: 600, end: 660 })));
  await expect(page1.locator("html")).not.toHaveClass(/dark/, { timeout: 1500 });

  await page1.getByRole("button", { name: "暗色模式" }).click();
  await expect(page1.locator("html")).toHaveClass(/dark/);
  await page2.evaluate(() => localStorage.setItem("farm:theme-hours:v1", JSON.stringify({ start: 1200, end: 1260 })));
  await page1.waitForTimeout(500);
  await expect(page1.locator("html")).toHaveClass(/dark/);
  await page1.getByRole("button", { name: "自动模式" }).click();
  await expect(page1.locator("html")).not.toHaveClass(/dark/);
  await page2.evaluate(() => localStorage.setItem("farm:theme-hours:v1", JSON.stringify({ start: 1260, end: 1321 })));
  await expect(page1.locator("html")).toHaveClass(/dark/, { timeout: 1500 });
});

test.describe("M01 补充：页头可达、桌面与暗色、横屏", () => {
  for (const [width, height] of [
    [320, 740],
    [360, 800],
    [390, 844],
    [412, 915],
  ] as const) {
    for (const dark of [false, true] as const) {
      test(`M01 页头无溢出且关键控件 44px ${width}x${height} ${dark ? "dark" : "light"}`, async ({ page }) => {
        test.setTimeout(60_000);
        await page.setViewportSize({ width, height });
        const hour = dark ? 22 : 10;
        await page.clock.install({ time: new Date(`2026-12-24T${String(hour).padStart(2, "0")}:00:00+08:00`) });
        await login(page.request);
        await installDaily(page, "2026-12-24", []);
        await page.goto("/");
        await expect(page.getByRole("heading", { name: "灵感农场" })).toBeVisible({ timeout: 15_000 });
        if (dark) await expect(page.locator("html")).toHaveClass(/dark/);
        else await expect(page.locator("html")).not.toHaveClass(/dark/);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        for (const name of [/外观与定时切换/, "退出", "记一笔"]) {
          const control = page.getByRole("button", { name: typeof name === "string" ? name : name }).first();
          const box = await control.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width + 0.5);
          expect(box!.width).toBeGreaterThanOrEqual(44);
          expect(box!.height).toBeGreaterThanOrEqual(44);
        }
        const headingBox = await page.getByRole("heading", { name: "灵感农场" }).boundingBox();
        expect(headingBox?.width ?? 0).toBeGreaterThan(0);
        await page.getByRole("button", { name: /外观与定时切换/ }).click();
        const dialog = page.getByRole("dialog", { name: "外观与定时切换" });
        await expect(dialog).toBeVisible();
        const rect = await dialog.boundingBox();
        expect(rect!.y).toBeGreaterThanOrEqual(0);
        expect(rect!.y + rect!.height).toBeLessThanOrEqual(height + 0.5);
        const switchButtons = dialog.getByRole("group", { name: "显示方式" }).getByRole("button");
        expect(await switchButtons.count()).toBe(3);
        for (let i = 0; i < 3; i += 1) {
          const box = await switchButtons.nth(i).boundingBox();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.width).toBeGreaterThanOrEqual(44);
        }
      });
    }
  }

  test("M01 桌面 1280 保留内联三态且弹层锚定可收", async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.clock.install({ time: new Date("2026-12-24T10:00:00+08:00") });
    await login(page.request);
    await installDaily(page, "2026-12-24", []);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "浅色模式" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "自动模式" })).toBeVisible();
    await expect(page.getByRole("button", { name: "暗色模式" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const trigger = page.getByRole("button", { name: /外观与定时切换/ });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "外观与定时切换" });
    const rect = await dialog.boundingBox();
    expect(rect).not.toBeNull();
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(1280 + 0.5);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("M01 横屏 740x320 弹层限高可滚动", async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 740, height: 320 });
    await page.clock.install({ time: new Date("2026-12-24T10:00:00+08:00") });
    await login(page.request);
    await installDaily(page, "2026-12-24", []);
    await page.goto("/");
    await page.getByRole("button", { name: /外观与定时切换/ }).click();
    const dialog = page.getByRole("dialog", { name: "外观与定时切换" });
    const rect = await dialog.boundingBox();
    expect(rect).not.toBeNull();
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(320 + 0.5);
    const scrollable = await dialog.evaluate((el) => getComputedStyle(el).overflowY === "auto");
    expect(scrollable).toBe(true);
  });
});

test.describe("M02 补充：多宽度与明暗命中", () => {
  for (const [width, height] of [
    [320, 740],
    [360, 800],
    [412, 915],
    [1280, 850],
  ] as const) {
    for (const dark of [false, true] as const) {
      test(`M02 ${width} ${dark ? "dark" : "light"} 真实命中`, async ({ page }) => {
        test.setTimeout(60_000);
        const today = logicalDate(new Date());
        await page.setViewportSize({ width, height });
        const hour = dark ? 22 : 10;
        await page.clock.install({ time: new Date(`${today}T${String(hour).padStart(2, "0")}:00:00+08:00`) });
        await login(page.request);
        const tasks = ["M02 多宽任务 1", "M02 多宽任务 2", "M02 多宽任务 3"];
        const payload = await installDaily(page, today, tasks, ["p1", "p2", "p2"]);
        const writes: Array<Record<string, unknown>> = [];
        await page.route(/\/api\/operations$/, (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const body = route.request().postDataJSON() as Record<string, unknown>;
          writes.push(body);
          const text = (body.payload as { text?: string }).text ?? "";
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              state: "committed",
              operationId: body.operationId,
              result: {
                path: payload.path,
                content: payload.content.replace("## 今日杂记\n", `- [ ] ${text} ^if-${randomUUID()}\n\n## 今日杂记\n`),
                sha: "b".repeat(40),
                taskId: randomUUID(),
              },
            }),
          });
        });
        await page.goto("/");
        await page.waitForTimeout(200);
        await page.evaluate((detail) => {
          window.dispatchEvent(new CustomEvent("daily:updated", { detail }));
        }, { sourceId: "m02-multi", date: today, path: payload.path, sha: payload.sha, content: payload.content });
        await expect(page.getByText(tasks[0], { exact: false }).first()).toBeVisible({ timeout: 15_000 });
        if (dark) await expect(page.locator("html")).toHaveClass(/dark/);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        const capture = page.getByRole("button", { name: "记一笔", exact: true }).first();
        const capturePoint = await pointFor(page, capture);
        expect(capturePoint.ok).toBe(true);
        expect(capturePoint.width).toBeGreaterThanOrEqual(44);
        expect(capturePoint.height).toBeGreaterThanOrEqual(44);

        const add = page.getByRole("button", { name: "添加新任务", exact: true });
        await page.getByPlaceholder("添加任务...").fill("多宽新增");
        await page.evaluate(() => {
          document.querySelector('input[placeholder="添加任务..."]')?.scrollIntoView({ block: "center" });
        });
        await page.waitForTimeout(150);
        const addPoint = await pointFor(page, add);
        expect(addPoint.inside).toBe(true);
        expect(addPoint.ok).toBe(true);
        await page.mouse.click(addPoint.x, addPoint.y);
        await expect(page.getByRole("dialog", { name: "记一笔" })).toHaveCount(0);
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].kind).toBe("addTask");
        await page.mouse.click(capturePoint.x, capturePoint.y);
        await expect(page.getByRole("dialog", { name: "记一笔" })).toBeVisible();
        expect(writes.length).toBe(1);
      });
    }
  }
});


test("M01/M02 修复后代表截图", async ({ page }) => {
  test.setTimeout(90_000);
  const today = logicalDate(new Date());
  const outDir = "../docs/plan/inspirations-farm-v2/evidence";
  await login(page.request);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.clock.install({ time: new Date(`${today}T10:00:00+08:00`) });
  const payload = await installDaily(page, today, ["校对项目介绍", "整理两篇阅读笔记", "回复小组邮件"], ["p1", "p2", "p2"]);
  await page.goto("/");
  await page.waitForTimeout(200);
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("daily:updated", { detail }));
  }, { sourceId: "m-shots", date: today, path: payload.path, sha: payload.sha, content: payload.content });
  await expect(page.getByText("校对项目介绍", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: `${outDir}/a1-mobile-fixes-360-light.png`, fullPage: false });
  await page.getByRole("button", { name: /外观与定时切换/ }).click();
  await expect(page.getByRole("dialog", { name: "外观与定时切换" })).toBeVisible();
  await page.screenshot({ path: `${outDir}/a1-mobile-fixes-360-appearance.png`, fullPage: false });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${outDir}/a1-mobile-fixes-390-light.png`, fullPage: false });
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.screenshot({ path: `${outDir}/a1-mobile-fixes-desktop-light.png`, fullPage: false });
  await page.getByRole("button", { name: "暗色模式" }).click();
  await page.screenshot({ path: `${outDir}/a1-mobile-fixes-desktop-dark.png`, fullPage: false });
});

test.describe("U1 弹层焦点与互斥", () => {
  test("U1 外观与捕获互斥，Tab 循环且关闭回焦", async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.clock.install({ time: new Date("2026-12-24T10:00:00+08:00") });
    await login(page.request);
    const payload = await installDaily(page, "2026-12-24", []);
    await page.goto("/");
    await page.waitForTimeout(200);
    await page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent("daily:updated", { detail }));
    }, { sourceId: "u1", date: "2026-12-24", path: payload.path, sha: payload.sha, content: payload.content });

    const trigger = page.getByRole("button", { name: /外观与定时切换/ });
    await trigger.click();
    const appearance = page.getByRole("dialog", { name: "外观与定时切换" });
    await expect(appearance).toBeVisible();
    // background controls are inert while appearance is open
    const captureBehind = page.getByRole("button", { name: "记一笔", exact: true }).first();
    await expect(page.locator(".farm-header")).toHaveAttribute("inert", "");
    // Shift+Tab stays inside the dialog
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press("Shift+Tab");
      const inside = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"][aria-labelledby="appearance-title"]');
        return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
      });
      expect(inside).toBe(true);
    }
    // Escape closes appearance, restores focus and unlocks background
    await page.keyboard.press("Escape");
    await expect(appearance).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page.locator(".farm-header")).not.toHaveAttribute("inert", "");

    // Capture sheet then appearance: only one modal may be open
    await captureBehind.click();
    const capture = page.getByRole("dialog", { name: "记一笔" });
    await expect(capture).toBeVisible();
    await expect(page.locator(".farm-header")).toHaveAttribute("inert", "");
    await page.keyboard.press("Escape");
    await expect(capture).toHaveCount(0);
    await expect(captureBehind).toBeFocused();
    await expect(page.locator(".farm-header")).not.toHaveAttribute("inert", "");
    // Only one modal element exists at any time while toggling between surfaces
    await trigger.click();
    await expect(page.getByRole("dialog", { name: "外观与定时切换" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "记一笔" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
