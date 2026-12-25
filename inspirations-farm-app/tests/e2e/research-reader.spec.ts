import { test, expect } from "@playwright/test";
import { CORE, login, mockDailyEmpty, openResearch, item } from "./research-fixture";

const MODE = process.env.RESEARCH_E2E_MODE ?? "enabled";

test.beforeEach(async ({ page }) => {
  test.skip(MODE !== "enabled", "requires research writes");
  await mockDailyEmpty(page);
  await page.request.post(`${CORE}/__test/reset`);
  await login(page);
});

test("reader: light read has no mandatory input, switches to deep, resumes, finishes and reopens", async ({ page }) => {
  await openResearch(page);
  // Open the synthetic paper card.
  await item(page, "Working Memory and Proof Search").getByRole("button", { name: "Working Memory and Proof Search", exact: true }).click();
  await expect(page.getByRole("region", { name: "材料详情" }).locator("h1")).toHaveText("Working Memory and Proof Search", { timeout: 20_000 });

  // Switch to light: no note textarea required, mark light done.
  await page.getByRole("group", { name: "阅读方式" }).getByRole("button", { name: "视野轻读" }).click();
  await expect(page.getByRole("button", { name: /看到这里就好/ })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("textarea[aria-label]")).toHaveCount(0);
  await page.getByRole("button", { name: /看到这里就好/ }).click();
  await expect(page.getByRole("button", { name: /轻读已结束/ })).toBeVisible({ timeout: 20_000 });

  // Switch to deep: six stages visible, no forced content.
  await page.getByRole("group", { name: "阅读方式" }).getByRole("button", { name: "研究精读" }).click();
  const stages = page.getByRole("group", { name: "精读阶段" });
  await expect(stages.getByRole("button")).toHaveCount(6, { timeout: 20_000 });
  await stages.getByRole("button", { name: /3 结果/ }).click();
  await page.getByLabel(/我的记录/).fill("两组差距可能是题目难度不同。");
  // Save and continue moves to stage 4.
  await page.getByRole("button", { name: /保存并继续/ }).click();
  await expect(stages.getByRole("button", { name: /4 质疑/ })).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  // Resume "next time" saves without moving.
  await page.getByLabel(/我的记录/).fill("还要看是否有难度匹配的对照。");
  await page.getByRole("button", { name: "下次继续" }).click();
  await expect(page.getByText("已保存当前阶段")).toBeVisible({ timeout: 20_000 });

  // Finish requires stage 6 + original declaration, then reopen.
  await stages.getByRole("button", { name: /5 复述/ }).click();
  await page.getByRole("button", { name: /保存并继续/ }).click();
  await expect(stages.getByRole("button", { name: /6 留档/ })).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "确认结束本轮精读" })).toHaveCount(0);
  await page.getByRole("button", { name: "我已读过本版原文" }).click();
  await page.getByRole("button", { name: "确认结束本轮精读" }).click();
  await expect(page.getByRole("heading", { name: "本轮精读已结束" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "重新打开精读" }).click();
  await expect(page.getByRole("group", { name: "精读阶段" })).toBeVisible({ timeout: 20_000 });
  // Notes survived the cycle.
  await page.getByRole("group", { name: "精读阶段" }).getByRole("button", { name: /3 结果/ }).click();
  await expect(page.getByLabel(/我的记录/)).toHaveValue("两组差距可能是题目难度不同。");
});

test("reader: news has no paper controls and preview is structured", async ({ page }) => {
  await openResearch(page);
  await item(page, "Synthetic research finding").getByRole("button", { name: "Synthetic research finding", exact: true }).click();
  await expect(page.getByRole("region", { name: "材料详情" }).locator("h1")).toHaveText("Synthetic research finding", { timeout: 20_000 });
  await expect(page.getByRole("group", { name: "阅读方式" })).toHaveCount(0);
  await expect(page.getByText("来自机构的消息，并非研究证据")).toBeVisible();
  await page.getByRole("button", { name: "阅读笔记预览" }).click();
  const dialog = page.getByRole("dialog", { name: "阅读笔记预览" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "来源与版本" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "机器解释（非本人观点）" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "个人理解" })).toBeVisible();
  await expect(dialog.getByText("仅预览，不会写入 Obsidian")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("reader: preferences validation and save preview does not change current issue", async ({ page }) => {
  await openResearch(page);
  const before = await page.locator("[data-research-item]").count();
  await page.getByRole("button", { name: "我的关注" }).click();
  await expect(page.getByRole("heading", { name: "我的关注" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "＋ 添加领域或科学问题" }).click();
  const labels = page.getByLabel(/方向 \d+/);
  await labels.nth(0).fill("记忆与推理");
  await page.getByLabel(/匹配词 1/).fill("Working Memory、记忆");
  await page.getByLabel("每期条数（1–30）").fill("12");
  // Invalid mix blocks request.
  const mixes = page.locator('input[type="number"]');
  await mixes.nth(0).fill("60");
  await mixes.nth(1).fill("20");
  await mixes.nth(2).fill("19");
  await page.getByRole("button", { name: "保存下期偏好" }).click();
  await expect(page.getByText("比例须为非负整数且合计 100")).toBeVisible();
  await mixes.nth(2).fill("20");
  await page.getByRole("button", { name: "保存下期偏好" }).click();
  await expect(page.getByText("下期偏好已保存").first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "← 取消并返回" }).click();
  await expect(page.getByRole("heading", { name: "林间科研简报" })).toBeVisible({ timeout: 20_000 });
  expect(await page.locator("[data-research-item]").count()).toBe(before);
});
