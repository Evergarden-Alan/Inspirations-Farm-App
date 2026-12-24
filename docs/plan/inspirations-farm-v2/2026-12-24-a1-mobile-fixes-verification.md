# 2026-12-24｜A1a/A1b 移动端与状态专项修复（M01–M04）验证记录

本记录只复核 [移动端独立复核单](2026-12-24-a1-mobile-review.md) 的 M01–M04，不修改原始复核报告或原始复现截图，不宣称 V09 完整通过。

## 范围与基线

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-24；A1a/A1b 联合收尾（M01–M04）；起点 `813d15a` + 既有 A1b 未提交工作区；本轮仅修改 `theme-toggle.tsx`、`capture-fab.tsx`、`workspace-shell.tsx`、`globals.css`、`use-theme.ts`、`next-action-card.tsx`、`daily-dashboard.tsx`，新增 `tests/e2e/a1-mobile-fixes.spec.ts` 与证据截图。
- 环境：Linux；Node `v26.15.1`；npm `12.2.3`；Next.js 16.5.0；Chromium 159.0.8154.6；生产构建 `next build && next start`；隔离测试 vault；mock Upstash `3101`；录制代理 `3102`；仅使用合成日记与拦截响应，未访问真实 Obsidian vault。
- 原始复现截图保持不变：`evidence/a1-settings-360.png`、`evidence/a1-overlap-390.png`。

## M01 移动端外观设置弹层（passed）

- 红灯：`tests/e2e/a1-mobile-fixes.spec.ts` M01 在 320×740、360×800、390×844、412×915 均失败（桌面态可见旧三态、移动端弹层参考旧结构）；修复前 y 坐标为负。
- 修复：`ThemeToggle` 使用 `createPortal` 将弹层挂到 `document.body`，脱离 `.farm-header` 的 `backdrop-filter` 祖先；移动端只保留 44×44 外观入口，三态收纳进弹层；弹层限高 `calc(100dvh-1rem)` 可内部滚动、安全区、关闭/Escape/焦点返回；桌面 1280 内联三态保留。
- 复验（Chromium，真实坐标点击/`elementFromPoint`）：
  - 四宽 320/360/390/412 明暗两态页头无横向溢出，品牌标题、记一笔、外观、退出可见且宽高 ≥44px；弹层在视口内，关闭按钮中心命中自身。
  - 桌面 1280 弹层锚定且 Escape 后焦点回触发点。
  - 横屏 740×320 弹层限高且 `overflow-y: auto`。
  - 修复后截图：`evidence/a1-mobile-fixes-360-appearance.png`、`evidence/a1-mobile-fixes-360-light.png`、`evidence/a1-mobile-fixes-390-light.png`、`evidence/a1-mobile-fixes-desktop-light.png`、`evidence/a1-mobile-fixes-desktop-dark.png`。

## M02 快速捕获遮挡任务操作（passed）

- 红灯：M02 初始 0/1/3/18 任务场景全部失败，`elementFromPoint` 显示“添加新任务”中心被捕获按钮/其他层命中。
- 修复：移除移动浮动 FAB，按 D 原型把唯一“记一笔”放入页头共享入口，继续复用 `CaptureProvider` 与唯一 `CaptureSheet`；保留导航、草稿、pending 与焦点恢复；未使用调高 z-index 或额外留白。
- 复验：
  - 0、1、3、18 个任务、页面顶部与底部滚动：`elementFromPoint` 命中新增、更多操作与记一笔自身；真实 `page.mouse.click` 添加任务仅发 1 次 `addTask`，不打开捕获抽屉；点击捕获只打开抽屉、不产生任务写入。
  - 320/360/390/412/1280 × 浅/暗：无横向溢出，记一笔 ≥44px，命中正确。
  - 修复后截图同上。

## M03 跨逻辑日后错误推荐（passed）

- 红灯：冻结 `D+1 03:59:35` 后推进 40 秒，主卡仍显示“今天优先级 P1 的待办”并带开始专注，`next-action-card` 不含切换入口。
- 修复：`currentLogicalDate !== viewDate` 时主卡进入 `stale-day` 状态，显示原日日期与“切换到 <新日>”按钮，不展示候选任务/开始专注；原日清单、专注与待核对保留；`switchToCurrentDate` 才切换；新日 503 与未切换状态可区分。
- 复验：M03 两条用例 passed（未切换显示旧日与切换按钮；点击后显示新日推荐；503 显示读取失败且不显示旧日任务）。

## M04 主题时段跨标签同步（passed）

- 红灯：两个真实页面自动模式，仅写 `farm:theme-hours:v1` 后第一页 1.5s 内仍为暗色。
- 修复：`use-theme.ts` 的 `storage` 订阅与自动模式刷新函数均监听 `THEME_HOURS_KEY`（含 `key === null` 清空）；自动模式立即按新时段重算；手动模式不被强制覆盖；切回自动读取最新配置。
- 复验：双页面真实 Chromium 用例 passed（自动即时由暗转浅、手动保持暗色、回到自动立即按最新时段变浅，再跨标签改时段即时变暗），无专注/草稿/任务/日期写入。

## 完整回归与失败再通过

| 检查 | 实际 | 结果 |
|---|---|---|
| `npm test` | 256/256 passed | passed |
| `npm run typecheck` | 退出 0 | passed |
| `npm run lint` | 退出 0 | passed |
| `npm run build` | 成功 | passed |
| `npm run test:recovery` | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| Hermes unittest | 20/20 OK | passed |
| `npx playwright test tests/e2e/a1-mobile-fixes.spec.ts` | 33 passed (38.4s) | passed |
| `npx playwright test`（全量） | 81 passed (3.9m) | passed |

- 红灯记录：M01 4 failed；M02 7 failed；M03 1 failed；M04 1 failed（随后逐项修复复跑）。
- 未运行：鸿蒙真机、软键盘、真实中文输入法候选确认、320/360 实际设备；这些均标 `not-run`，不以 Chromium 模拟代替真机确认。

## 工作区保护与下一步

- 未覆盖、删除或修改 Codex 的规划文档（`19-core0b-design.md`、`20-core0b-plan.md`、`21-a1c-design.md`、`22-a1c-plan.md`、`2026-12-24-a1-mobile-review.md`、原始 `evidence/` 截图、README/04/11 修订）。
- 下一步：等待 Codex 独立复验 M01–M04；不宣称完整 V09。
