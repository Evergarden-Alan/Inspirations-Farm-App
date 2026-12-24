import { createTaskLocator, type DailyTask, type DailyTaskLocator } from "./markdown-utils";

export const FOCUS_TIMER_STORAGE_KEY = "farm_focus_timer";
export const FOCUS_TIMER_CHANNEL = "farm-focus-timer";

export interface FocusTargetSession {
  taskLocator: DailyTaskLocator;
  elapsedSeconds: number;
  baseDurationSeconds: number | null;
}

export interface FocusTimerState {
  version: 3;
  sessionId: string;
  ownerId: string;
  date: string;
  path: string;
  task: DailyTaskLocator;
  targetMode: "task" | "subtasks";
  sessions: FocusTargetSession[];
  activeSessionIndex: number;
  segmentStartedAt: number;
  segmentElapsedSeconds: number;
  isPaused: boolean;
}

interface LegacyFocusTimerState {
  version: 1;
  date: string;
  path: string;
  task: DailyTaskLocator;
  startTime: number;
  pausedDuration: number;
  isPaused: boolean;
}

type FocusTimerTargetInput = Pick<FocusTimerState, "date" | "path" | "task"> & {
  targetMode?: FocusTimerState["targetMode"];
  sessions?: Array<Pick<FocusTargetSession, "taskLocator" | "baseDurationSeconds">>;
};

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isTaskLocator(value: unknown): value is DailyTaskLocator {
  if (!value || typeof value !== "object") return false;
  const task = value as Partial<DailyTaskLocator>;
  return (
    typeof task.lineNumber === "number" &&
    Number.isInteger(task.lineNumber) &&
    task.lineNumber >= 0 &&
    typeof task.text === "string" &&
    typeof task.indent === "string" &&
    (typeof task.parentText === "string" || task.parentText === null)
  );
}

function isFocusTargetSession(value: unknown): value is FocusTargetSession {
  if (!value || typeof value !== "object") return false;
  const session = value as Partial<FocusTargetSession>;
  return (
    isTaskLocator(session.taskLocator) &&
    isNonNegativeFinite(session.elapsedSeconds) &&
    Number.isInteger(session.elapsedSeconds) &&
    (session.baseDurationSeconds === null ||
      (isNonNegativeFinite(session.baseDurationSeconds) &&
        Number.isInteger(session.baseDurationSeconds)))
  );
}

function isFocusTimerStateShape(value: unknown, version: 2 | 3): boolean {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<FocusTimerState>;
  if (
    state.version !== version ||
    typeof state.sessionId !== "string" ||
    state.sessionId.length === 0 ||
    state.sessionId.length > 200 ||
    typeof state.date !== "string" ||
    typeof state.path !== "string" ||
    !isTaskLocator(state.task) ||
    (state.targetMode !== "task" && state.targetMode !== "subtasks") ||
    !Array.isArray(state.sessions) ||
    state.sessions.length === 0 ||
    state.sessions.length > 100 ||
    !state.sessions.every(isFocusTargetSession) ||
    typeof state.activeSessionIndex !== "number" ||
    !Number.isInteger(state.activeSessionIndex) ||
    state.activeSessionIndex < 0 ||
    state.activeSessionIndex >= state.sessions.length ||
    !isNonNegativeFinite(state.segmentStartedAt) ||
    !isNonNegativeFinite(state.segmentElapsedSeconds) ||
    !Number.isInteger(state.segmentElapsedSeconds) ||
    typeof state.isPaused !== "boolean"
  ) {
    return false;
  }
  if (version === 3) {
    return typeof state.ownerId === "string" && state.ownerId.length > 0 && state.ownerId.length <= 200;
  }
  return true;
}

function isFocusTimerStateV3(value: unknown): value is FocusTimerState {
  return isFocusTimerStateShape(value, 3);
}

function isFocusTimerStateV2(value: unknown): value is LegacyFocusTimerStateV2 {
  return isFocusTimerStateShape(value, 2);
}

interface LegacyFocusTimerStateV2 {
  version: 2;
  sessionId: string;
  date: string;
  path: string;
  task: DailyTaskLocator;
  targetMode: FocusTimerState["targetMode"];
  sessions: FocusTargetSession[];
  activeSessionIndex: number;
  segmentStartedAt: number;
  segmentElapsedSeconds: number;
  isPaused: boolean;
}

function isLegacyFocusTimerState(value: unknown): value is LegacyFocusTimerState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<LegacyFocusTimerState>;
  return (
    state.version === 1 &&
    typeof state.date === "string" &&
    typeof state.path === "string" &&
    isTaskLocator(state.task) &&
    isNonNegativeFinite(state.startTime) &&
    isNonNegativeFinite(state.pausedDuration) &&
    typeof state.isPaused === "boolean"
  );
}

function createSessionId(now: number): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `focus-${now}-${Math.random().toString(36).slice(2)}`;
}

export function createFocusTimerState(
  target: FocusTimerTargetInput,
  now = Date.now(),
  sessionId = createSessionId(now),
  ownerId = "legacy"
): FocusTimerState {
  const sessions = target.sessions?.length
    ? target.sessions.map((session) => ({ ...session, elapsedSeconds: 0 }))
    : [{ taskLocator: target.task, elapsedSeconds: 0, baseDurationSeconds: null }];

  return {
    version: 3,
    sessionId,
    ownerId,
    date: target.date,
    path: target.path,
    task: target.task,
    targetMode: target.targetMode ?? "task",
    sessions,
    activeSessionIndex: 0,
    segmentStartedAt: now,
    segmentElapsedSeconds: 0,
    isPaused: false,
  };
}

function resolveLegacyTask(
  tasks: DailyTask[],
  locator: DailyTaskLocator
): DailyTask | null {
  if (locator.taskId) {
    const matches = tasks.filter((task) => task.taskId === locator.taskId);
    return matches.length === 1 ? matches[0] : null;
  }
  const text = locator.text.trim();
  const matches = tasks.filter((task) => {
    const current = createTaskLocator(task, tasks);
    return current.text === text &&
      current.indent === locator.indent &&
      current.parentText === (locator.parentText ?? null) &&
      task.lineNumber === locator.lineNumber;
  });
  if (matches.length !== 1) return null;
  if (!matches[0].taskId) return null;
  return matches[0];
}

export function migrateFocusTimerState(
  value: unknown,
  tasks: DailyTask[]
): FocusTimerState | null {
  if (isFocusTimerStateV3(value)) return value;
  if (isFocusTimerStateV2(value)) {
    const task = resolveLegacyTask(tasks, value.task);
    if (!task) return null;
    const migratedTask = createTaskLocator(task, tasks);
    const sessions: FocusTargetSession[] = [];
    for (const session of value.sessions) {
      const target = resolveLegacyTask(tasks, session.taskLocator);
      if (!target) return null;
      sessions.push({
        taskLocator: createTaskLocator(target, tasks),
        elapsedSeconds: session.elapsedSeconds,
        baseDurationSeconds: session.baseDurationSeconds,
      });
    }
    return {
      version: 3,
      sessionId: value.sessionId,
      ownerId: "legacy",
      date: value.date,
      path: value.path,
      task: migratedTask,
      targetMode: value.targetMode,
      sessions,
      activeSessionIndex: value.activeSessionIndex,
      segmentStartedAt: value.segmentStartedAt,
      segmentElapsedSeconds: value.segmentElapsedSeconds,
      isPaused: value.isPaused,
    };
  }
  if (!isLegacyFocusTimerState(value)) return null;
  const task = resolveLegacyTask(tasks, value.task);
  if (!task) return null;
  const migratedTask = createTaskLocator(task, tasks);
  return {
    version: 3,
    sessionId: `legacy-${value.startTime}-${value.task.lineNumber}`,
    ownerId: "legacy",
    date: value.date,
    path: value.path,
    task: migratedTask,
    targetMode: "task",
    sessions: [{ taskLocator: migratedTask, elapsedSeconds: 0, baseDurationSeconds: null }],
    activeSessionIndex: 0,
    segmentStartedAt: value.startTime,
    segmentElapsedSeconds: value.isPaused ? Math.floor(value.pausedDuration) : 0,
    isPaused: value.isPaused,
  };
}

export function parseFocusTimerState(
  value: unknown,
  tasks?: DailyTask[]
): FocusTimerState | null {
  if (isFocusTimerStateV3(value)) return value;
  if (tasks && (isFocusTimerStateV2(value) || isLegacyFocusTimerState(value))) {
    return migrateFocusTimerState(value, tasks);
  }
  return null;
}

export function getActiveSegmentElapsedSeconds(
  state: FocusTimerState,
  now = Date.now()
): number {
  if (state.isPaused) return state.segmentElapsedSeconds;
  const runningSeconds = Math.max(0, Math.floor((now - state.segmentStartedAt) / 1000));
  return state.segmentElapsedSeconds + runningSeconds;
}

export function getFocusSessionElapsedSeconds(
  state: FocusTimerState,
  sessionIndex: number,
  now = Date.now()
): number {
  const session = state.sessions[sessionIndex];
  if (!session) return 0;
  return session.elapsedSeconds +
    (sessionIndex === state.activeSessionIndex
      ? getActiveSegmentElapsedSeconds(state, now)
      : 0);
}

export function getFocusElapsedSeconds(
  state: FocusTimerState,
  now = Date.now()
): number {
  return state.sessions.reduce((total, session) => total + session.elapsedSeconds, 0) +
    getActiveSegmentElapsedSeconds(state, now);
}

function settleActiveSegment(state: FocusTimerState, now: number): FocusTimerState {
  const activeElapsed = getActiveSegmentElapsedSeconds(state, now);
  const sessions = state.sessions.map((session, index) =>
    index === state.activeSessionIndex
      ? { ...session, elapsedSeconds: session.elapsedSeconds + activeElapsed }
      : session
  );

  return {
    ...state,
    sessions,
    segmentStartedAt: now,
    segmentElapsedSeconds: 0,
  };
}

export function switchFocusSession(
  state: FocusTimerState,
  nextIndex: number,
  now = Date.now()
): FocusTimerState {
  if (!Number.isInteger(nextIndex) || nextIndex < 0 || nextIndex >= state.sessions.length) {
    return state;
  }
  if (nextIndex === state.activeSessionIndex) return state;

  return {
    ...settleActiveSegment(state, now),
    activeSessionIndex: nextIndex,
  };
}

export function pauseFocusTimer(
  state: FocusTimerState,
  now = Date.now()
): FocusTimerState {
  if (state.isPaused) return state;
  return {
    ...state,
    segmentStartedAt: now,
    segmentElapsedSeconds: getActiveSegmentElapsedSeconds(state, now),
    isPaused: true,
  };
}

export function resumeFocusTimer(
  state: FocusTimerState,
  now = Date.now()
): FocusTimerState {
  if (!state.isPaused) return state;
  return {
    ...state,
    segmentStartedAt: now,
    isPaused: false,
  };
}

export function finalizeFocusTimer(
  state: FocusTimerState,
  now = Date.now()
): FocusTimerState {
  return {
    ...settleActiveSegment(state, now),
    isPaused: true,
  };
}

export type FocusTimerReadResult =
  | { kind: "empty" }
  | { kind: "ok"; state: FocusTimerState; migrated?: boolean }
  | { kind: "needs-resolution"; raw: unknown; reason: string };

export function readFocusTimerStorage(
  tasks?: DailyTask[],
  expectedDate?: string
): FocusTimerReadResult {
  if (typeof window === "undefined") return { kind: "empty" };
  let text: string | null;
  try {
    text = localStorage.getItem(FOCUS_TIMER_STORAGE_KEY);
  } catch {
    return { kind: "empty" };
  }
  if (!text) return { kind: "empty" };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "needs-resolution", raw: text, reason: "invalid" };
  }
  if (isFocusTimerStateV3(raw)) return { kind: "ok", state: raw };
  const legacyDate =
    raw && typeof raw === "object" && typeof (raw as { date?: unknown }).date === "string"
      ? (raw as { date: string }).date
      : null;
  if (tasks && (expectedDate === undefined || legacyDate === expectedDate)) {
    const migrated = migrateFocusTimerState(raw, tasks);
    if (migrated) {
      saveFocusTimerState(migrated);
      return { kind: "ok", state: migrated, migrated: true };
    }
  }
  return {
    kind: "needs-resolution",
    raw,
    reason: isFocusTimerStateV2(raw) || isLegacyFocusTimerState(raw) ? "legacy-ambiguous" : "invalid",
  };
}

export function readFocusTimerState(tasks?: DailyTask[]): FocusTimerState | null {
  const result = readFocusTimerStorage(tasks);
  return result.kind === "ok" ? result.state : null;
}

export function saveFocusTimerState(state: FocusTimerState): void {
  localStorage.setItem(FOCUS_TIMER_STORAGE_KEY, JSON.stringify(state));
}

export function clearFocusTimerState(sessionId?: string): void {
  if (typeof window === "undefined") return;
  if (!sessionId) {
    localStorage.removeItem(FOCUS_TIMER_STORAGE_KEY);
    return;
  }
  try {
    const raw = localStorage.getItem(FOCUS_TIMER_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { sessionId?: unknown };
    if (parsed.sessionId === sessionId) localStorage.removeItem(FOCUS_TIMER_STORAGE_KEY);
  } catch {
    // Preserve unreadable records for explicit inspection/discard.
  }
}

export function isFocusOwner(state: FocusTimerState, ownerId: string): boolean {
  return ownerId.length > 0 && state.ownerId === ownerId;
}

export function takeOverFocusTimer(state: FocusTimerState, ownerId: string): FocusTimerState {
  return { ...state, ownerId };
}
