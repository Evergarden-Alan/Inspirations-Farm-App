import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("focus timer uses BroadcastChannel ownership, explicit takeover and session-scoped clear", () => {
  const timer = read("../src/features/focus/focus-timer.tsx");
  const owner = read("../src/lib/focus-tab-owner.ts");
  assert.match(owner, /BroadcastChannel/);
  assert.match(owner, /FOCUS_TIMER_CHANNEL/);
  assert.match(timer, /focus-tab-owner/);
  assert.match(timer, /接管/);
  assert.match(timer, /isFocusOwner/);
  assert.match(timer, /clearFocusTimerState\(finalizedState\.sessionId\)/);
});

test("daily dashboard preserves cross-day focus and offers explicit continue/save/discard", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  assert.match(daily, /readFocusTimerStorage/);
  assert.match(daily, /原日期/);
  assert.match(daily, /保存到原日期/);
  assert.match(daily, /丢弃/);
  assert.match(daily, /clearFocusTimerState\(.*sessionId/);
  assert.ok(!/if \(stored\.date !== date \|\| stored\.path !== state\.path\) \{\s*clearFocusTimerState\(\)/.test(daily));
});
