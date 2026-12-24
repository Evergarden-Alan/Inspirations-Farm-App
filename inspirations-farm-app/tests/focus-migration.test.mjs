import assert from "node:assert/strict";
import test from "node:test";
import {
  clearFocusTimerState,
  createFocusTimerState,
  isFocusOwner,
  migrateFocusTimerState,
  readFocusTimerStorage,
  saveFocusTimerState,
  takeOverFocusTimer,
  FOCUS_TIMER_CHANNEL,
} from "../src/lib/focus-timer-state.ts";
import { createTaskLocator, parseTasks } from "../src/lib/markdown-utils.ts";
import { applyFocusSessionDurations } from "../src/lib/focus-session.ts";

const id = "11111111-1111-4111-8111-111111111111";
const content = `- [ ] 任务 A ^if-${id}\n- [ ] same\n- [ ] same\n`;

test("v2 locator migrates strictly only when task match is unambiguous", () => {
  const tasks = parseTasks(content);
  const v2 = {
    version: 2, sessionId: "s1", date: "2026-07-01", path: "Journal/Daily/2026-07-01.md",
    task: { lineNumber: 0, text: "任务 A", indent: "", parentText: null },
    targetMode: "task",
    sessions: [{ taskLocator: { lineNumber: 0, text: "任务 A", indent: "", parentText: null }, elapsedSeconds: 12, baseDurationSeconds: 0 }],
    activeSessionIndex: 0, segmentStartedAt: 1000, segmentElapsedSeconds: 0, isPaused: true,
  };
  const migrated = migrateFocusTimerState(v2, tasks);
  assert.equal(migrated?.version, 3);
  assert.equal(migrated?.task.taskId, id);
  assert.equal(migrated?.sessions[0].taskLocator.taskId, id);
  assert.equal(migrated?.ownerId, "legacy");

  const ambiguous = migrateFocusTimerState({
    ...v2,
    task: { lineNumber: 2, text: "same", indent: "", parentText: null },
    sessions: [{ taskLocator: { lineNumber: 2, text: "same", indent: "", parentText: null }, elapsedSeconds: 12, baseDurationSeconds: 0 }],
  }, tasks);
  assert.equal(ambiguous, null);
});

test("ownership takeover updates owner and keeps session identity", () => {
  const tasks = parseTasks(content);
  const state = createFocusTimerState(
    {
      date: "2026-07-01",
      path: "Journal/Daily/2026-07-01.md",
      task: createTaskLocator(tasks[0], tasks),
      sessions: [{ taskLocator: createTaskLocator(tasks[0], tasks), baseDurationSeconds: 0 }],
    },
    1000,
    "session-1",
    "tab-a",
  );
  assert.equal(state.version, 3);
  assert.equal(FOCUS_TIMER_CHANNEL, "farm-focus-timer");
  assert.equal(isFocusOwner(state, "tab-a"), true);
  const taken = takeOverFocusTimer(state, "tab-b");
  assert.equal(isFocusOwner(taken, "tab-b"), true);
  assert.equal(taken.sessionId, state.sessionId);
  assert.equal(state.ownerId, "tab-a");
});

test("all-zero focus session makes no markdown changes", () => {
  const tasks = parseTasks(content);
  const updated = applyFocusSessionDurations(content, [{
    task: createTaskLocator(tasks[0], tasks),
    baseDurationSeconds: 0,
    additionalSeconds: 0,
  }]);
  assert.equal(updated, content);
});

test("v2 migration refuses a surviving same-name task without a stable taskId", () => {
  const legacyContent = "- [ ] 父\n  - [ ] same\n  - [ ] same\n";
  const legacyTasks = parseTasks(legacyContent);
  const deletedFirst = parseTasks("- [ ] 父\n  - [ ] same\n");
  const v2 = {
    version: 2, sessionId: "s-legacy", date: "2026-07-01", path: "Journal/Daily/2026-07-01.md",
    task: { lineNumber: 1, text: "same", indent: "  ", parentText: "父" },
    targetMode: "task",
    sessions: [{ taskLocator: { lineNumber: 1, text: "same", indent: "  ", parentText: "父" }, elapsedSeconds: 60, baseDurationSeconds: 0 }],
    activeSessionIndex: 0, segmentStartedAt: 1000, segmentElapsedSeconds: 0, isPaused: true,
  };
  assert.equal(migrateFocusTimerState(v2, deletedFirst), null);
  assert.equal(legacyTasks.filter((task) => task.taskId === null).length, 3);
});

test("v3 cross-day focus record survives reads without tasks and clears only its session", () => {
  const store = new Map();
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  try {
    const tasks = parseTasks(content);
    const state = createFocusTimerState(
      {
        date: "2026-07-01",
        path: "Journal/Daily/2026-07-01.md",
        task: createTaskLocator(tasks[0], tasks),
        sessions: [{ taskLocator: createTaskLocator(tasks[0], tasks), baseDurationSeconds: 0 }],
      },
      1000,
      "session-cross-day",
      "tab-a",
    );
    saveFocusTimerState(state);
    const reading = readFocusTimerStorage(undefined);
    assert.equal(reading.kind, "ok");
    if (reading.kind === "ok") {
      assert.equal(reading.state.date, "2026-07-01");
      assert.equal(reading.state.sessionId, "session-cross-day");
      assert.equal(reading.state.sessions[0].elapsedSeconds, 0);
    }
    clearFocusTimerState("other-session");
    assert.equal(readFocusTimerStorage(undefined).kind, "ok");
    clearFocusTimerState("session-cross-day");
    assert.equal(readFocusTimerStorage(undefined).kind, "empty");
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});

test("legacy focus migration only runs with tasks for the stored date", () => {
  const store = new Map();
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  try {
    const tasks = parseTasks(content);
    const v2 = {
      version: 2,
      sessionId: "legacy-cross-day",
      date: "2026-07-01",
      path: "Journal/Daily/2026-07-01.md",
      task: { lineNumber: 0, text: "任务 A", indent: "", parentText: null },
      targetMode: "task",
      sessions: [
        {
          taskLocator: { lineNumber: 0, text: "任务 A", indent: "", parentText: null },
          elapsedSeconds: 12,
          baseDurationSeconds: 0,
        },
      ],
      activeSessionIndex: 0,
      segmentStartedAt: 1000,
      segmentElapsedSeconds: 0,
      isPaused: true,
    };
    globalThis.localStorage.setItem("farm_focus_timer", JSON.stringify(v2));
    const wrongDay = readFocusTimerStorage(tasks, "2026-07-02");
    assert.equal(wrongDay.kind, "needs-resolution");
    assert.equal(JSON.parse(store.get("farm_focus_timer")).version, 2);
    const sameDay = readFocusTimerStorage(tasks, "2026-07-01");
    assert.equal(sameDay.kind, "ok");
    if (sameDay.kind === "ok") {
      assert.equal(sameDay.state.date, "2026-07-01");
      assert.equal(sameDay.state.task.taskId, id);
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});
