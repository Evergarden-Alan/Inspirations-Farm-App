"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { Plus, Loader2, Circle, CheckCircle2, CornerDownRight, Check, CalendarCheck2, Trash2, Timer, MoreHorizontal } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeSanitize from "rehype-sanitize";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PriorityPicker, type Priority } from "@/components/priority-picker";
import { apiFetch, apiOperation, getOperationStatus, AuthError } from "@/lib/api";
import { useLogicalDay } from "@/components/app-shell/logical-day-provider";
import { createRequestGate } from "@/lib/request-generation";
import {
  createSourceId,
  DAILY_UPDATED_EVENT,
  INSPIRATION_UPDATED_EVENT,
  type DailyUpdatedDetail,
  type InspirationUpdatedDetail,
} from "@/lib/content-events";
import {
  createTaskLocator,
  locateTask,
  type DailyTask,
  type DailyTaskLocator,
} from "@/lib/markdown-utils";
import { projectToday } from "@/features/daily/today-projection";
import { candidateKey, isSnoozed, rankCandidates } from "@/features/daily/next-action";
import { NextActionCard } from "@/features/daily/next-action-card";
import { FixedAgenda } from "@/features/daily/fixed-agenda";
import type { ScheduleAccess } from "@/features/daily/schedule-editor";
import { useTodayExtras } from "@/features/daily/use-today-extras";
import { selectAgenda } from "@/features/daily/agenda-action";
import {
  clearFocusTimerState,
  createFocusTimerState,
  finalizeFocusTimer,
  isFocusOwner,
  readFocusTimerStorage,
  saveFocusTimerState,
  takeOverFocusTimer,
  type FocusTimerState,
} from "@/lib/focus-timer-state";
import { broadcastFocusCleared, broadcastFocusState, getTabOwnerId } from "@/lib/focus-tab-owner";
import {
  formatSecondsToMdDuration,
  parseDurationToSeconds,
} from "@/lib/focus-duration";
import { FocusTimer } from "@/features/focus/focus-timer";
import { toast } from "@/components/app-shell/toast";
import type { OperationKind } from "@/lib/operation-engine";
import {
  errorDaySnapshot,
  expectedDailyPath,
  isReadySnapshotFor,
  loadingDaySnapshot,
  responseToDaySnapshot,
  type DaySnapshot,
} from "@/lib/day-snapshot";

interface DailyDashboardProps {
  initialDate?: string;
  initialSnapshot?: DaySnapshot;
  extrasEnabled?: boolean;
  scheduleAccess?: ScheduleAccess;
}

interface PendingOperationRecord {
  operationId: string;
  targetDate: string;
  kind: OperationKind;
  targetId?: string | null;
}

interface TaskDraft {
  newTask: string;
  taskPriority: Priority;
  subText: string;
  subtaskTarget: DailyTaskLocator | null;
}

const EMPTY_TASK_DRAFT: TaskDraft = {
  newTask: "",
  taskPriority: "p2",
  subText: "",
  subtaskTarget: null,
};

function sameTaskTarget(
  left: DailyTaskLocator | null,
  right: DailyTaskLocator | null
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.taskId || right.taskId) return left.taskId === right.taskId;
  return left.lineNumber === right.lineNumber && left.text === right.text;
}

interface FocusSession {
  task: DailyTask;
  timer: FocusTimerState;
  targetLabels: string[];
}

type FocusRecovery =
  | { kind: "state"; state: FocusTimerState; otherDay: boolean }
  | { kind: "needs-resolution" };

function recoveredTask(state: FocusTimerState): DailyTask {
  const locator = state.task;
  return {
    id: -1,
    parentId: null,
    text: locator.text,
    displayText: locator.text,
    sourceIdeaId: null,
    done: false,
    indentLevel: locator.indentLevel ?? 0,
    indent: locator.indent,
    lineNumber: locator.lineNumber,
    priority: "p2",
    focusDuration: null,
    taskId: locator.taskId ?? null,
  };
}

function getFocusTargetLabels(timer: FocusTimerState, tasks: DailyTask[]): string[] {
  return timer.sessions.map((session) =>
    locateTask(tasks, session.taskLocator)?.displayText ?? session.taskLocator.text
  );
}

function fillMissingFocusBaselines(
  timer: FocusTimerState,
  tasks: DailyTask[]
): FocusTimerState {
  let changed = false;
  const sessions = timer.sessions.map((session) => {
    if (session.baseDurationSeconds !== null) return session;
    const task = locateTask(tasks, session.taskLocator);
    if (!task) return session;
    changed = true;
    return {
      ...session,
      baseDurationSeconds: parseDurationToSeconds(task.focusDuration) ?? 0,
    };
  });
  return changed ? { ...timer, sessions } : timer;
}

function getTaskSubtreeSize(tasks: DailyTask[], index: number): number {
  const parentLevel = tasks[index].indentLevel;
  let size = 1;

  for (let i = index + 1; i < tasks.length; i++) {
    if (tasks[i].indentLevel <= parentLevel) break;
    size++;
  }

  return size;
}

function currentTimeMs(): number {
  return Date.now();
}

export function DailyDashboard({ initialSnapshot, initialDate, extrasEnabled = false, scheduleAccess = { read: false, write: false } }: DailyDashboardProps = {}) {
  const {
    viewDate: date,
    currentLogicalDate,
    switchToDate,
    switchToCurrentDate,
  } = useLogicalDay();

  const initialSnapshotForView = (() => {
    const matchesView =
      (initialDate === undefined || initialDate === date) &&
      initialSnapshot?.date === date;
    if (!matchesView || !initialSnapshot) return loadingDaySnapshot(date);
    if (initialSnapshot.status === "ready" && !isReadySnapshotFor(initialSnapshot, date)) {
      return errorDaySnapshot(date, "snapshot-mismatch");
    }
    return initialSnapshot;
  })();
  const [snapshot, setSnapshot] = useState<DaySnapshot>(initialSnapshotForView);
  const snapshotRef = useRef<DaySnapshot>(initialSnapshotForView);
  const snapshotEpochRef = useRef(0);
  const [previousReadyDate, setPreviousReadyDate] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const [draftsByDate, setDraftsByDate] = useState<Record<string, TaskDraft>>({});
  const [errorsByDate, setErrorsByDate] = useState<Record<string, string | null>>({});
  const [pendingOperations, setPendingOperations] = useState<PendingOperationRecord[]>([]);
  const [deleteConfirmFor, setDeleteConfirmFor] = useState<number | null>(null);
  const [deletingTaskId, setDeletingTaskId] = useState<number | null>(null);
  const [taskMenuFor, setTaskMenuFor] = useState<number | null>(null);
  const [focusSession, setFocusSession] = useState<FocusSession | null>(null);
  const [focusTimerOpen, setFocusTimerOpen] = useState(false);
  const [focusRecovery, setFocusRecovery] = useState<FocusRecovery | null>(null);
  const [snoozedByDate, setSnoozedByDate] = useState<Record<string, Record<string, { snoozedUntil: number }>>>({});
  const [candidateChoice, setCandidateChoice] = useState<Record<string, string | null>>({});
  const [clockMs, setClockMs] = useState<number>(() => Date.now());
  const [extrasRefreshKey, setExtrasRefreshKey] = useState(0);
  const extrasState = useTodayExtras(extrasEnabled, date, extrasRefreshKey);
  const agendaSelection = extrasState.status === "ready" || extrasState.status === "partial"
    ? selectAgenda(
        clockMs,
        extrasState.data.slots.map((slot) => ({
          key: `${slot.ruleId}:${slot.slotId}:${slot.localStartDate}`,
          start: Date.parse(slot.startsAt),
          end: slot.endsAt ? Date.parse(slot.endsAt) : null,
        }))
      )
    : null;
  const focusSessionRef = useRef<FocusSession | null>(null);
  const [sourceId] = useState(createSourceId);
  const [tabOwnerId] = useState(getTabOwnerId);
  const gateRef = useRef(createRequestGate());
  const loadedDateRef = useRef(date);
  const dateRef = useRef(date);

  const currentDraft = draftsByDate[date] ?? EMPTY_TASK_DRAFT;
  const newTask = currentDraft.newTask;
  const taskPriority = currentDraft.taskPriority;
  const subText = currentDraft.subText;
  const error = errorsByDate[date] ?? null;
  const isPendingForDate = (targetDate: string) =>
    pendingOperations.some((record) => record.targetDate === targetDate);
  const busy = acting || isPendingForDate(date);

  function updateDraft(targetDate: string, patch: Partial<TaskDraft>) {
    setDraftsByDate((prev) => ({
      ...prev,
      [targetDate]: { ...EMPTY_TASK_DRAFT, ...prev[targetDate], ...patch },
    }));
  }

  function clearFocusSessionFor(sessionId: string) {
    if (focusSessionRef.current?.timer.sessionId !== sessionId) return;
    focusSessionRef.current = null;
    setFocusSession(null);
    setFocusTimerOpen(false);
  }

  function clearTaskDraftAfterWrite(
    targetDate: string,
    submittedRaw: string,
    submittedPriority: Priority
  ) {
    if (dateRef.current !== targetDate) return;
    setDraftsByDate((prev) => {
      const current = { ...EMPTY_TASK_DRAFT, ...prev[targetDate] };
      if (
        current.newTask !== submittedRaw ||
        current.taskPriority !== submittedPriority
      ) {
        return prev;
      }
      return {
        ...prev,
        [targetDate]: { ...current, newTask: "", taskPriority: "p2" },
      };
    });
  }

  function clearSubtaskDraftAfterWrite(
    targetDate: string,
    submittedRaw: string,
    submittedTarget: DailyTaskLocator
  ) {
    if (dateRef.current !== targetDate) return;
    setDraftsByDate((prev) => {
      const current = { ...EMPTY_TASK_DRAFT, ...prev[targetDate] };
      if (
        current.subText !== submittedRaw ||
        !sameTaskTarget(current.subtaskTarget, submittedTarget)
      ) {
        return prev;
      }
      return {
        ...prev,
        [targetDate]: { ...current, subText: "", subtaskTarget: null },
      };
    });
  }

  function clearSubtaskDraftForDate(targetDate: string) {
    if (dateRef.current !== targetDate) return;
    setDraftsByDate((prev) => {
      const current = { ...EMPTY_TASK_DRAFT, ...prev[targetDate] };
      if (!current.subText && current.subtaskTarget === null) return prev;
      return {
        ...prev,
        [targetDate]: { ...current, subText: "", subtaskTarget: null },
      };
    });
  }

  const commitSnapshot = useCallback((next: DaySnapshot) => {
    snapshotRef.current = next;
    snapshotEpochRef.current += 1;
    setSnapshot(next);
    setDeleteConfirmFor(null);
    setTaskMenuFor(null);
    setDeletingTaskId(null);
    if (next.status === "ready" || next.status === "missing") {
      setErrorsByDate((prev) => (prev[next.date] ? { ...prev, [next.date]: null } : prev));
    }
    if (isReadySnapshotFor(next, next.date)) setPreviousReadyDate(null);
  }, []);

  const loadDay = useCallback(
    async (targetDate: string) => {
      const token = gateRef.current.begin();
      try {
        const res = await apiFetch(`/api/daily?date=${encodeURIComponent(targetDate)}`);
        let payload: unknown = null;
        try {
          payload = await res.json();
        } catch {
          payload = null;
        }
        if (!gateRef.current.isLatest(token) || dateRef.current !== targetDate) return;
        const next = res.ok
          ? responseToDaySnapshot(targetDate, payload)
          : errorDaySnapshot(targetDate, `read-failed-${res.status}`);
        commitSnapshot(next);
      } catch (err) {
        if (err instanceof AuthError) return;
        if (gateRef.current.isLatest(token) && dateRef.current === targetDate) {
          commitSnapshot(errorDaySnapshot(targetDate, "read-failed"));
        }
      }
    },
    [commitSnapshot]
  );

  function setErrorForDate(targetDate: string, message: string | null) {
    setErrorsByDate((prev) => ({ ...prev, [targetDate]: message }));
  }

  function recordPending(
    operationId: string | undefined,
    targetDate: string,
    kind: OperationKind,
    targetId: string | null = null
  ) {
    if (!operationId) return;
    setPendingOperations((prev) =>
      prev.some((record) => record.operationId === operationId)
        ? prev
        : [...prev, { operationId, targetDate, kind, targetId }]
    );
    setErrorForDate(targetDate, null);
  }

  useEffect(() => {
    dateRef.current = date;
  }, [date]);

  useEffect(() => {
    focusSessionRef.current = focusSession;
  }, [focusSession]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    function onScheduleUpdated() {
      setExtrasRefreshKey((value) => value + 1);
    }
    window.addEventListener("farm:schedule-updated", onScheduleUpdated);
    return () => window.removeEventListener("farm:schedule-updated", onScheduleUpdated);
  }, []);

  // ── Recover focus state whenever the visible day snapshot changes ──
  useEffect(() => {
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (update: () => void) => {
      recoveryTimer = setTimeout(update, 0);
    };
    const cleanup = () => {
      if (recoveryTimer) clearTimeout(recoveryTimer);
    };

    const storage = readFocusTimerStorage(snapshot.status === "ready" ? snapshot.tasks : undefined, date);
    if (storage.kind === "empty") {
      schedule(() => setFocusRecovery((current) => (current ? null : current)));
      return cleanup;
    }
    if (storage.kind === "needs-resolution") {
      schedule(() => setFocusRecovery({ kind: "needs-resolution" }));
      return cleanup;
    }
    const stored = storage.state;
    if (stored.date !== date || stored.path !== expectedDailyPath(date)) {
      schedule(() => setFocusRecovery({ kind: "state", state: stored, otherDay: true }));
      return cleanup;
    }
    if (snapshot.status !== "ready" || !snapshot.tasks || !snapshot.path) return cleanup;
    const activeTask = locateTask(snapshot.tasks, stored.task);
    if (!activeTask) {
      schedule(() => setFocusRecovery({ kind: "needs-resolution" }));
      return cleanup;
    }
    const restored = fillMissingFocusBaselines(stored, snapshot.tasks);
    if (restored !== stored) saveFocusTimerState(restored);
    schedule(() => {
      setFocusRecovery(null);
      const existing = focusSessionRef.current;
      if (existing?.timer.sessionId === restored.sessionId) {
        if (existing.timer !== restored || existing.task.id !== activeTask.id) {
          setFocusSession({
            task: activeTask,
            timer: restored,
            targetLabels: getFocusTargetLabels(restored, snapshot.tasks!),
          });
        }
        return;
      }
      setFocusSession({
        task: activeTask,
        timer: restored,
        targetLabels: getFocusTargetLabels(restored, snapshot.tasks!),
      });
      setFocusTimerOpen(true);
    });
    return cleanup;
  }, [date, snapshot.date, snapshot.path, snapshot.status, snapshot.tasks]);

  function publishDaily(targetDate: string, content: string, sha: string, path: string): boolean {
    if (targetDate !== dateRef.current) return false;
    const next = responseToDaySnapshot(targetDate, {
      ok: true,
      exists: true,
      path,
      sha,
      content,
    });
    if (!isReadySnapshotFor(next, targetDate)) return false;
    gateRef.current.cancel();
    setDeleteConfirmFor(null);
    commitSnapshot(next);
    window.dispatchEvent(
      new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
        detail: { sourceId, date: targetDate, path, sha, content },
      })
    );
    return true;
  }

  async function handleVerifyPending(record: PendingOperationRecord) {
    if (acting) return;
    const requestDate = record.targetDate;
    setActing(true);
    setErrorForDate(requestDate, null);
    try {
      const status = await getOperationStatus(record.operationId);
      if (status.state === "committed") {
        setPendingOperations((prev) =>
          prev.filter((candidate) => candidate.operationId !== record.operationId)
        );
        if (record.kind === "saveFocusSession" && record.targetId) {
          clearFocusTimerState(record.targetId);
          broadcastFocusCleared(record.targetId);
          clearFocusSessionFor(record.targetId);
          setFocusRecovery((current) =>
            current?.kind === "state" && current.state.sessionId === record.targetId
              ? null
              : current
          );
        }
        if (dateRef.current === requestDate) {
          await loadDay(requestDate);
        }
        window.dispatchEvent(
          new CustomEvent<InspirationUpdatedDetail>(INSPIRATION_UPDATED_EVENT, {
            detail: { sourceId },
          })
        );
      } else {
        setErrorForDate(requestDate, "结果仍未确认，请稍后重新核对");
      }
    } catch (err) {
      if (!(err instanceof AuthError)) setErrorForDate(requestDate, "核对失败，请稍后重试");
    } finally {
      setActing(false);
    }
  }

  function handleRetry() {
    const targetDate = date;
    gateRef.current.cancel();
    commitSnapshot(loadingDaySnapshot(targetDate));
    void loadDay(targetDate);
  }

  // ── Events / date changes ───────────────────────────
  useEffect(() => {
    function handleDailyUpdate(event: Event) {
      const detail = (event as CustomEvent<DailyUpdatedDetail>).detail;
      if (detail?.sourceId === sourceId) return;
      const currentDate = dateRef.current;
      if (detail?.date !== currentDate) return;
      const next = responseToDaySnapshot(currentDate, {
        ok: true,
        exists: true,
        path: detail.path,
        sha: detail.sha,
        content: detail.content,
      });
      if (!isReadySnapshotFor(next, currentDate)) return;
      gateRef.current.cancel();
      setDeleteConfirmFor(null);
      setTaskMenuFor(null);
      commitSnapshot(next);
    }
    window.addEventListener(DAILY_UPDATED_EVENT, handleDailyUpdate);
    return () => window.removeEventListener(DAILY_UPDATED_EVENT, handleDailyUpdate);
  }, [commitSnapshot, sourceId]);

  useEffect(() => {
    if (snapshotRef.current.status === "loading" && snapshotRef.current.date === date) {
      void loadDay(date);
    }
    // Initial load only; date changes are handled by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (loadedDateRef.current === date) return;
    const previousDate = loadedDateRef.current;
    loadedDateRef.current = date;
    dateRef.current = date;
    const previousSnapshot = snapshotRef.current;
    setPreviousReadyDate(
      isReadySnapshotFor(previousSnapshot, previousDate) ? previousDate : null
    );
    gateRef.current.cancel();
    setDeleteConfirmFor(null);
    setDeletingTaskId(null);
    setTaskMenuFor(null);
    commitSnapshot(loadingDaySnapshot(date));
    void loadDay(date);
  }, [date, commitSnapshot, loadDay]);

  // ── Create journal ──────────────────────────────────
  async function handleCreate() {
    const requestDate = date;
    const requestEpoch = snapshotEpochRef.current;
    const currentSnapshot = snapshotRef.current;
    if (acting || isPendingForDate(requestDate)) return;
    if (!(currentSnapshot.date === requestDate && currentSnapshot.status === "missing")) return;

    setActing(true);
    setErrorForDate(requestDate, null);
    try {
      const result = await apiOperation("createDaily", {}, { targetDate: requestDate });
      if (result.state === "pending_verification") {
        recordPending(result.operationId, requestDate, "createDaily");
        return;
      }
      if (!result.ok) {
        setErrorForDate(requestDate, result.error ?? "Failed to create");
        return;
      }
      if (dateRef.current !== requestDate) return;
      if (snapshotEpochRef.current !== requestEpoch) return;
      const content = result.result?.content;
      const sha = result.result?.sha;
      const path = result.result?.path;
      if (
        typeof content === "string" &&
        typeof sha === "string" &&
        typeof path === "string" &&
        publishDaily(requestDate, content, sha, path)
      ) {
        return;
      }
      await loadDay(requestDate);
    } catch (err) {
      if (!(err instanceof AuthError)) {
        setErrorForDate(requestDate, "Network error");
      }
    } finally {
      setActing(false);
    }
  }

  // ── Toggle with target-value server operation ───────
  async function handleToggle(
    index: number,
    row?: { sha: string; locator: DailyTaskLocator }
  ) {
    const requestDate = date;
    const requestEpoch = snapshotEpochRef.current;
    const currentSnapshot = snapshotRef.current;
    if (acting || isPendingForDate(requestDate)) return;
    if (!isReadySnapshotFor(currentSnapshot, requestDate)) return;

    let originalTask: DailyTask | undefined = currentSnapshot.tasks[index];
    if (row) {
      if (currentSnapshot.sha !== row.sha) {
        void loadDay(requestDate);
        return;
      }
      const located = locateTask(currentSnapshot.tasks, row.locator);
      if (!located || !originalTask || located.id !== originalTask.id) {
        void loadDay(requestDate);
        return;
      }
      originalTask = located;
    }
    if (!originalTask) return;
    const runningTask = focusSession?.timer.date === requestDate
      ? locateTask(currentSnapshot.tasks, focusSession.timer.task)
      : undefined;
    if (runningTask?.id === originalTask.id) {
      setFocusTimerOpen(true);
      toast.info("该任务正在计时，请在专注模式中完成或中止");
      return;
    }

    const locator = createTaskLocator(originalTask, currentSnapshot.tasks);
    const baseRevision = currentSnapshot.sha;
    setActing(true);
    setErrorForDate(requestDate, null);

    try {
      const result = await apiOperation(
        "setTaskDone",
        { task: locator, done: !originalTask.done },
        { targetDate: requestDate, baseRevision },
      );
      if (result.state === "pending_verification") {
        recordPending(result.operationId, requestDate, "setTaskDone", originalTask.taskId);
        return;
      }
      if (!result.ok) {
        const conflict = result.code === "STALE_REVISION" || result.code === "HEAD_CONFLICT";
        setErrorForDate(requestDate, conflict ? "操作冲突，请刷新重试" : result.error ?? "Failed to update");
        if (conflict && dateRef.current === requestDate && snapshotEpochRef.current === requestEpoch) {
          await loadDay(requestDate);
        }
        return;
      }
      if (dateRef.current !== requestDate) return;
      if (snapshotEpochRef.current !== requestEpoch) return;
      const latest = snapshotRef.current;
      if (!isReadySnapshotFor(latest, requestDate) || latest.sha !== baseRevision) return;
      const content = String(result.result?.content ?? latest.content);
      const sha = String(result.result?.sha ?? latest.sha);
      const path = String(result.result?.path ?? latest.path);
      if (publishDaily(requestDate, content, sha, path)) {
        if (Array.isArray(result.result?.archivedIdeaIds) && result.result.archivedIdeaIds.length > 0) {
          window.dispatchEvent(
            new CustomEvent<InspirationUpdatedDetail>(INSPIRATION_UPDATED_EVENT, { detail: { sourceId } })
          );
        }
      }
    } catch (err) {
      if (!(err instanceof AuthError)) {
        setErrorForDate(requestDate, "Network error");
      }
    } finally {
      setActing(false);
    }
  }

  // ── Add top-level task ──────────────────────────────
  async function handleAddTask() {
    const requestDate = date;
    const requestEpoch = snapshotEpochRef.current;
    const currentSnapshot = snapshotRef.current;
    if (acting || isPendingForDate(requestDate)) return;
    if (!isReadySnapshotFor(currentSnapshot, requestDate)) return;

    const submittedRaw = newTask;
    const text = submittedRaw.trim();
    const submittedPriority = taskPriority;
    if (!text) return;
    const baseRevision = currentSnapshot.sha;
    setActing(true);
    setErrorForDate(requestDate, null);

    try {
      const result = await apiOperation(
        "addTask",
        { text, priority: submittedPriority },
        { targetDate: requestDate, baseRevision },
      );
      if (result.state === "pending_verification") {
        recordPending(result.operationId, requestDate, "addTask");
        return;
      }
      if (!result.ok) {
        const conflict = result.code === "STALE_REVISION" || result.code === "HEAD_CONFLICT";
        setErrorForDate(requestDate, conflict ? "操作冲突，请刷新重试" : result.error ?? "Failed to add task");
        if (conflict && dateRef.current === requestDate && snapshotEpochRef.current === requestEpoch) {
          await loadDay(requestDate);
        }
        return;
      }
      if (dateRef.current !== requestDate) return;
      if (snapshotEpochRef.current !== requestEpoch) return;
      const latest = snapshotRef.current;
      if (!isReadySnapshotFor(latest, requestDate) || latest.sha !== baseRevision) return;
      if (dateRef.current === requestDate) {
        clearTaskDraftAfterWrite(requestDate, submittedRaw, submittedPriority);
      }
      const content = String(result.result?.content ?? latest.content);
      const sha = String(result.result?.sha ?? latest.sha);
      const path = String(result.result?.path ?? latest.path);
      publishDaily(requestDate, content, sha, path);
    } catch (err) {
      if (!(err instanceof AuthError)) {
        setErrorForDate(requestDate, "Network error");
      }
    } finally {
      setActing(false);
    }
  }

  // ── Add sub-task ────────────────────────────────────
  async function handleAddSub(parentTask: DailyTask) {
    const requestDate = date;
    const requestEpoch = snapshotEpochRef.current;
    const currentSnapshot = snapshotRef.current;
    if (acting || isPendingForDate(requestDate)) return;
    if (!isReadySnapshotFor(currentSnapshot, requestDate)) return;

    const submittedRaw = subText;
    const text = submittedRaw.trim();
    if (!text) return;
    const parentLocator =
      currentDraft.subtaskTarget ?? createTaskLocator(parentTask, currentSnapshot.tasks);
    const submittedTarget = parentLocator;
    const baseRevision = currentSnapshot.sha;
    setActing(true);
    setErrorForDate(requestDate, null);

    try {
      const result = await apiOperation(
        "addSubtask",
        { parent: parentLocator, text },
        { targetDate: requestDate, baseRevision },
      );
      if (result.state === "pending_verification") {
        recordPending(result.operationId, requestDate, "addSubtask", parentTask.taskId);
        return;
      }
      if (!result.ok) {
        const conflict = result.code === "STALE_REVISION" || result.code === "HEAD_CONFLICT";
        setErrorForDate(requestDate, conflict ? "操作冲突，请刷新重试" : result.error ?? "Failed to add subtask");
        if (conflict && dateRef.current === requestDate && snapshotEpochRef.current === requestEpoch) {
          await loadDay(requestDate);
        }
        return;
      }
      if (dateRef.current !== requestDate) return;
      if (snapshotEpochRef.current !== requestEpoch) return;
      const latest = snapshotRef.current;
      if (!isReadySnapshotFor(latest, requestDate) || latest.sha !== baseRevision) return;
      if (dateRef.current === requestDate) {
        clearSubtaskDraftAfterWrite(requestDate, submittedRaw, submittedTarget);
      }
      const content = String(result.result?.content ?? latest.content);
      const sha = String(result.result?.sha ?? latest.sha);
      const path = String(result.result?.path ?? latest.path);
      publishDaily(requestDate, content, sha, path);
    } catch (err) {
      if (!(err instanceof AuthError)) {
        setErrorForDate(requestDate, "Network error");
      }
    } finally {
      setActing(false);
    }
  }

  // ── Delete task subtree ─────────────────────────────
  async function handleDeleteTask(
    task: DailyTask,
    row?: { sha: string; locator: DailyTaskLocator }
  ) {
    const requestDate = date;
    const requestEpoch = snapshotEpochRef.current;
    const currentSnapshot = snapshotRef.current;
    if (acting || isPendingForDate(requestDate)) return;
    if (!isReadySnapshotFor(currentSnapshot, requestDate)) return;

    if (row) {
      if (currentSnapshot.sha !== row.sha) {
        void loadDay(requestDate);
        return;
      }
      const located = locateTask(currentSnapshot.tasks, row.locator);
      if (!located || located.id !== task.id) {
        void loadDay(requestDate);
        return;
      }
      task = located;
    }

    const tasks = currentSnapshot.tasks;
    const taskIndex = tasks.findIndex((candidate) => candidate.id === task.id);
    const protectedLocators = focusSession?.timer.date === requestDate
      ? [
          focusSession.timer.task,
          ...focusSession.timer.sessions.map((session) => session.taskLocator),
        ]
      : [];
    const protectedTaskIndices = protectedLocators
      .map((locator) => locateTask(tasks, locator))
      .filter((candidate): candidate is DailyTask => Boolean(candidate))
      .map((candidate) => tasks.findIndex((taskCandidate) => taskCandidate.id === candidate.id));
    const subtreeEnd = taskIndex >= 0
      ? taskIndex + getTaskSubtreeSize(tasks, taskIndex)
      : taskIndex;

    if (
      taskIndex >= 0 &&
      protectedTaskIndices.some(
        (protectedIndex) => protectedIndex >= taskIndex && protectedIndex < subtreeEnd
      )
    ) {
      setDeleteConfirmFor(null);
      setTaskMenuFor(null);
      setFocusTimerOpen(true);
      toast.info("正在计时的任务不能删除，请先结束并保存或中止计时");
      return;
    }

    const locator = createTaskLocator(task, tasks);
    const baseRevision = currentSnapshot.sha;
    setActing(true);
    setDeletingTaskId(task.id);
    setErrorForDate(requestDate, null);

    try {
      const result = await apiOperation(
        "deleteTask",
        { task: locator },
        { targetDate: requestDate, baseRevision },
      );
      if (result.state === "pending_verification") {
        recordPending(result.operationId, requestDate, "deleteTask", task.taskId);
        return;
      }
      if (!result.ok) {
        const conflict = result.code === "STALE_REVISION" || result.code === "HEAD_CONFLICT";
        setErrorForDate(requestDate, conflict ? "操作冲突，请刷新重试" : result.error ?? "删除任务失败");
        if (conflict && dateRef.current === requestDate && snapshotEpochRef.current === requestEpoch) {
          await loadDay(requestDate);
        }
        return;
      }
      if (dateRef.current !== requestDate) return;
      if (snapshotEpochRef.current !== requestEpoch) return;
      const latest = snapshotRef.current;
      if (!isReadySnapshotFor(latest, requestDate) || latest.sha !== baseRevision) return;
      setDeleteConfirmFor(null);
      clearSubtaskDraftForDate(requestDate);
      if (typeof result.result?.content === "string") {
        const content = result.result.content;
        const sha = String(result.result.sha ?? latest.sha);
        const path = String(result.result?.path ?? latest.path);
        publishDaily(requestDate, content, sha, path);
      } else {
        await loadDay(requestDate);
      }
    } catch (err) {
      if (!(err instanceof AuthError)) {
        setErrorForDate(requestDate, "请求响应中断，正在同步最新任务状态");
        if (dateRef.current === requestDate && snapshotEpochRef.current === requestEpoch) {
          await loadDay(requestDate);
        }
      }
    } finally {
      setDeletingTaskId(null);
      setActing(false);
    }
  }

  function handleSubKeyDown(e: React.KeyboardEvent, parent: DailyTask) {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleAddSub(parent);
    }
    if (e.key === "Escape") {
      updateDraft(date, { subtaskTarget: null, subText: "" });
    }
  }

  // ── Focus session ────────────────────────────────────
  function handleOpenFocusTimer(
    task: DailyTask,
    row?: { sha: string; locator: DailyTaskLocator }
  ) {
    const currentSnapshot = snapshotRef.current;
    if (acting || isPendingForDate(date) || !isReadySnapshotFor(currentSnapshot, date)) return;
    if (row) {
      if (currentSnapshot.sha !== row.sha) {
        void loadDay(date);
        return;
      }
      const located = locateTask(currentSnapshot.tasks, row.locator);
      if (!located || located.id !== task.id) {
        void loadDay(date);
        return;
      }
      task = located;
    }
    setErrorForDate(date, null);

    const storage = readFocusTimerStorage(currentSnapshot.tasks, date);
    if (storage.kind === "needs-resolution") {
      setFocusRecovery({ kind: "needs-resolution" });
      return;
    }
    if (storage.kind === "ok") {
      const stored = storage.state;
      if (stored.date !== date || stored.path !== currentSnapshot.path) {
        setFocusRecovery({ kind: "state", state: stored, otherDay: true });
        return;
      }
      const activeTask = locateTask(currentSnapshot.tasks, stored.task);
      if (!activeTask) {
        setFocusRecovery({ kind: "needs-resolution" });
        return;
      }
      if (activeTask.id !== task.id) {
        toast.info(`「${activeTask.displayText}」正在计时，请先结束或中止`);
        return;
      }
      const restored = fillMissingFocusBaselines(stored, currentSnapshot.tasks);
      if (restored !== stored) saveFocusTimerState(restored);
      setFocusSession({
        task: activeTask,
        timer: restored,
        targetLabels: getFocusTargetLabels(restored, currentSnapshot.tasks),
      });
      setFocusTimerOpen(true);
      return;
    }

    const directSubtasks = currentSnapshot.tasks.filter(
      (candidate) => candidate.parentId === task.id && !candidate.done
    );
    const targets = directSubtasks.length > 0 ? directSubtasks : [task];
    const timer = createFocusTimerState({
      date,
      path: currentSnapshot.path,
      task: createTaskLocator(task, currentSnapshot.tasks),
      targetMode: directSubtasks.length > 0 ? "subtasks" : "task",
      sessions: targets.map((target) => ({
        taskLocator: createTaskLocator(target, currentSnapshot.tasks),
        baseDurationSeconds: parseDurationToSeconds(target.focusDuration) ?? 0,
      })),
    }, currentTimeMs(), undefined, tabOwnerId);
    saveFocusTimerState(timer);
    setFocusSession({
      task,
      timer,
      targetLabels: targets.map((target) => target.displayText),
    });
    setFocusTimerOpen(true);
  }

  function handleContinueRecoveredFocus() {
    if (!focusRecovery || focusRecovery.kind !== "state") return;
    const stored = focusRecovery.state;
    if (!isFocusOwner(stored, tabOwnerId)) {
      toast.info("请先接管该专注会话");
      return;
    }
    setFocusRecovery(null);
    setFocusSession({
      task: recoveredTask(stored),
      timer: stored,
      targetLabels: stored.sessions.map((session) => session.taskLocator.text),
    });
    setFocusTimerOpen(true);
  }

  async function handleSaveRecoveredFocus() {
    if (!focusRecovery || focusRecovery.kind !== "state") return;
    if (!isFocusOwner(focusRecovery.state, tabOwnerId)) {
      toast.info("请先接管该专注会话");
      return;
    }
    const finalized = finalizeFocusTimer(focusRecovery.state, currentTimeMs());
    const saved = await handleSaveFocusSession(finalized);
    if (saved) {
      clearFocusTimerState(finalized.sessionId);
      setFocusRecovery(null);
      clearFocusSessionFor(finalized.sessionId);
    }
  }

  function handleTakeOverRecoveredFocus() {
    if (!focusRecovery || focusRecovery.kind !== "state") return;
    const next = takeOverFocusTimer(focusRecovery.state, tabOwnerId);
    saveFocusTimerState(next);
    broadcastFocusState(next);
    setFocusRecovery({ ...focusRecovery, state: next });
  }

  function handleDiscardRecoveredFocus() {
    if (!focusRecovery) return;
    if (focusRecovery.kind === "state") {
      if (!isFocusOwner(focusRecovery.state, tabOwnerId)) {
        toast.info("请先接管该专注会话");
        return;
      }
      clearFocusTimerState(focusRecovery.state.sessionId);
      broadcastFocusCleared(focusRecovery.state.sessionId);
      clearFocusSessionFor(focusRecovery.state.sessionId);
    } else {
      clearFocusTimerState();
    }
    setFocusRecovery(null);
  }

  async function handleSaveFocusSession(timer: FocusTimerState): Promise<boolean> {
    const requestDate = timer.date;
    const requestEpoch = snapshotEpochRef.current;
    if (acting || isPendingForDate(requestDate)) return false;

    const sessionsWithTime = timer.sessions.filter((session) => session.elapsedSeconds > 0);
    if (sessionsWithTime.length === 0) {
      toast.info("没有可保存的专注时长");
      return true;
    }
    const sessions = sessionsWithTime;
    if (sessions.some((session) => session.baseDurationSeconds === null)) {
      setErrorForDate(requestDate, "计时目标已发生变化，无法确认原有时长");
      return false;
    }

    setActing(true);
    setErrorForDate(requestDate, null);

    try {
      let baseRevision: string;
      if (timer.date === dateRef.current) {
        const currentSnapshot = snapshotRef.current;
        if (!isReadySnapshotFor(currentSnapshot, requestDate)) return false;
        baseRevision = currentSnapshot.sha;
      } else {
        const res = await apiFetch(`/api/daily?date=${encodeURIComponent(timer.date)}`);
        let payload: unknown = null;
        try {
          payload = await res.json();
        } catch {
          payload = null;
        }
        const previousDay = res.ok
          ? responseToDaySnapshot(timer.date, payload)
          : errorDaySnapshot(timer.date, "read-failed");
        if (!isReadySnapshotFor(previousDay, timer.date)) {
          setErrorForDate(timer.date, "原日期日记不存在或无法读取");
          return false;
        }
        baseRevision = previousDay.sha;
      }
      const result = await apiOperation(
        "saveFocusSession",
        {
          sessionId: timer.sessionId,
          sessions: sessions.map((session) => ({
            task: session.taskLocator,
            baseDurationSeconds: session.baseDurationSeconds,
            additionalSeconds: session.elapsedSeconds,
          })),
        },
        { targetDate: timer.date, baseRevision },
      );
      if (result.state === "pending_verification") {
        recordPending(result.operationId, timer.date, "saveFocusSession", timer.sessionId);
        return false;
      }
      if (!result.ok) {
        const conflict = result.code === "STALE_REVISION" || result.code === "HEAD_CONFLICT";
        setErrorForDate(
          timer.date,
          conflict ? "任务或已有时长已发生变化，请确认后重试" : result.error ?? "计时结果保存失败，请重试"
        );
        if (
          conflict &&
          dateRef.current === timer.date &&
          snapshotEpochRef.current === requestEpoch
        ) {
          await loadDay(timer.date);
        }
        return false;
      }
      if (timer.date === dateRef.current) {
        const latest = snapshotRef.current;
        if (isReadySnapshotFor(latest, timer.date) && latest.sha === baseRevision) {
          const content = String(result.result?.content ?? latest.content);
          const sha = String(result.result?.sha ?? latest.sha);
          const path = String(result.result?.path ?? latest.path);
          publishDaily(timer.date, content, sha, path);
        } else if (isReadySnapshotFor(latest, timer.date)) {
          void loadDay(timer.date);
        }
      } else {
        setFocusRecovery((current) =>
          current?.kind === "state" && current.state.sessionId === timer.sessionId
            ? null
            : current
        );
      }
      toast.success(`专注时长已保存 · ${formatSecondsToMdDuration(
        sessions.reduce((total, session) => total + session.elapsedSeconds, 0)
      )}`);
      return true;
    } catch (err) {
      if (!(err instanceof AuthError)) {
        setErrorForDate(timer.date, "计时结果保存失败，请重试");
      }
      return false;
    } finally {
      setActing(false);
    }
  }

  // ── Render ──────────────────────────────────────────
  const pendingNotices = pendingOperations.map((record) => (
    <div
      key={record.operationId}
      className="farm-alert-error flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs"
      role="alert"
    >
      <span>原日期 {record.targetDate} 结果待确认，请先核对结果后再操作</span>
      <button
        type="button"
        onClick={() => void handleVerifyPending(record)}
        disabled={acting}
        className="shrink-0 underline disabled:opacity-50"
      >
        核对结果
      </button>
    </div>
  ));

  const errorNotice = error ? (
    <p className="farm-alert-error px-3 py-2 text-xs" role="alert">{error}</p>
  ) : null;

  const focusRecoveryNotice = focusRecovery ? (
    <div role="alert" className="farm-alert-error flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
      {focusRecovery.kind === "needs-resolution" ? (
        <span>专注记录待核对，原始数据已保留</span>
      ) : (
        <span>发现 {focusRecovery.state.date} 未保存的专注记录</span>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {focusRecovery.kind === "state" && !isFocusOwner(focusRecovery.state, tabOwnerId) ? (
          <button type="button" onClick={handleTakeOverRecoveredFocus} disabled={acting} className="underline disabled:opacity-50">接管计时</button>
        ) : (
          <>
            {focusRecovery.kind === "state" && (
              <>
                <button type="button" onClick={handleContinueRecoveredFocus} disabled={acting} className="underline disabled:opacity-50">继续原日期计时</button>
                <button type="button" onClick={() => void handleSaveRecoveredFocus()} disabled={acting} className="underline disabled:opacity-50">保存到原日期</button>
              </>
            )}
            <button type="button" onClick={handleDiscardRecoveredFocus} disabled={acting} className="underline disabled:opacity-50">丢弃</button>
          </>
        )}
      </div>
    </div>
  ) : null;

  const focusTimerModal = (
    <AnimatePresence>
      {focusTimerOpen && focusSession && (
        <FocusTimer
          key={focusSession.timer.sessionId}
          task={focusSession.task}
          targetLabels={focusSession.targetLabels}
          initialState={focusSession.timer}
          onTimerStateChange={(timer) => {
            setFocusSession((current) => current?.timer.sessionId === timer.sessionId
              ? { ...current, timer }
              : current);
          }}
          onComplete={handleSaveFocusSession}
          onFinished={() => {
            setFocusTimerOpen(false);
            setFocusSession(null);
          }}
          onClose={() => {
            setFocusTimerOpen(false);
          }}
          onAbort={() => {
            setErrorForDate(focusSession.timer.date, null);
            setFocusTimerOpen(false);
            setFocusSession(null);
          }}
        />
      )}
    </AnimatePresence>
  );

  if (snapshot.date === date && snapshot.status === "error") {
    return (
      <>
      <Card className="farm-panel">
        <CardContent className="space-y-4 p-8 text-center">
          <div className="farm-section-icon mx-auto">
            <CalendarCheck2 className="size-5" strokeWidth={1.8} />
          </div>
          <div>
            <p className="farm-display text-xl text-[var(--farm-ink)]">读取失败</p>
            <p className="mt-1 text-xs text-[var(--farm-muted)]">{date} · 暂时无法读取今日日程</p>
          </div>
          {focusRecoveryNotice}
          {pendingNotices}
          {errorNotice}
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button
              type="button"
              onClick={handleRetry}
              disabled={acting}
              className="farm-primary-button h-10 px-5"
            >
              {acting ? "重试中..." : "重试"}
            </Button>
            {previousReadyDate && (
              <Button
                type="button"
                variant="outline"
                onClick={() => switchToDate(previousReadyDate)}
                disabled={acting}
                className="h-10 px-5"
              >
                返回 {previousReadyDate}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      <FixedAgenda state={extrasState} viewDate={date} nowMs={clockMs} access={scheduleAccess} refreshKey={extrasRefreshKey} />
      {focusTimerModal}
      </>
    );
  }

  if (snapshot.date === date && snapshot.status === "missing") {
    return (
      <>
      <Card className="farm-panel">
        <CardContent className="space-y-5 p-8 text-center">
          <div className="farm-section-icon mx-auto">
            <CalendarCheck2 className="size-5" strokeWidth={1.8} />
          </div>
          <div>
            <p className="farm-display text-xl text-[var(--farm-ink)]">今天还是一张白纸</p>
            <p className="mt-1 text-xs text-[var(--farm-muted)]">{date} · 写下今天想完成的事</p>
          </div>
          {focusRecoveryNotice}
          {pendingNotices}
          {errorNotice}
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button
              onClick={handleCreate}
              disabled={busy}
              className="farm-primary-button h-10 px-5"
            >
              {acting ? "创建中..." : "创建今日日程"}
            </Button>
            {previousReadyDate && (
              <Button
                type="button"
                variant="outline"
                onClick={() => switchToDate(previousReadyDate)}
                disabled={acting}
                className="h-10 px-5"
              >
                返回 {previousReadyDate}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      <FixedAgenda state={extrasState} viewDate={date} nowMs={clockMs} access={scheduleAccess} refreshKey={extrasRefreshKey} />
      {focusTimerModal}
      </>
    );
  }

  if (!isReadySnapshotFor(snapshot, date)) {
    return (
      <>
      <Card className="farm-panel">
        <CardContent className="space-y-3 p-8 text-center text-sm text-[var(--farm-muted)]">
          {focusRecoveryNotice}
          {pendingNotices}
          {errorNotice}
          <p>{date} · 正在翻开今天的日程...</p>
        </CardContent>
      </Card>
      {focusTimerModal}
      </>
    );
  }

  function snoozeCandidate(key: string) {
    const now = clockMs;
    const logical = new Date(`${date}T12:00:00+08:00`).getTime() + 16 * 60 * 60 * 1000;
    const until = Math.min(now + 30 * 60 * 1000, logical);
    setSnoozedByDate((prev) => ({
      ...prev,
      [date]: { ...(prev[date] ?? {}), [key]: { snoozedUntil: until } },
    }));
    if (candidateChoice[date] === key) {
      setCandidateChoice((prev) => ({ ...prev, [date]: null }));
    }
    setClockMs(currentTimeMs());
  }

  function unsnoozeCandidate(key: string) {
    setSnoozedByDate((prev) => {
      const current = { ...(prev[date] ?? {}) };
      delete current[key];
      return { ...prev, [date]: current };
    });
  }

  function swapCandidate() {
    if (candidateRows.length < 2 || !currentCandidate) return;
    const index = candidateRows.findIndex((row) => row.key === currentCandidate.key);
    const next = candidateRows[(index + 1) % candidateRows.length];
    setCandidateChoice((prev) => ({ ...prev, [date]: next.key }));
  }

  const readySnapshot = snapshot;
  const projection = projectToday(readySnapshot.content, readySnapshot.tasks);
  const viewRows = projection.status === "ready" ? projection.rows : [];
  const doneCount = projection.doneCount;
  const totalCount = projection.leaves.length;
  const activeFocusTask = focusSession && focusSession.timer.date === date
    ? locateTask(readySnapshot.tasks, focusSession.timer.task)
    : undefined;
  const activeSubtaskTask = currentDraft.subtaskTarget
    ? locateTask(readySnapshot.tasks, currentDraft.subtaskTarget)
    : undefined;
  const candidateRows = rankCandidates(
    projection.leaves.map((row) => ({
      key: candidateKey(date, readySnapshot.sha, row.task, row.locator),
      priority: row.task.priority,
      lineNumber: row.task.lineNumber,
      done: row.task.done,
      row,
    })),
    new Set(
      Object.entries(snoozedByDate[date] ?? {})
        .filter(([, record]) => isSnoozed(record, clockMs))
        .map(([key]) => key),
    ),
  );
  const selectedCandidateKey = candidateChoice[date] ?? null;
  const selectedIndex = candidateRows.findIndex((row) => row.key === selectedCandidateKey);
  const currentCandidate = selectedIndex >= 0 ? candidateRows[selectedIndex] : candidateRows[0];
  const activeSnoozedKeys = new Set(
    Object.entries(snoozedByDate[date] ?? {})
      .filter(([, record]) => isSnoozed(record, clockMs))
      .map(([key]) => key),
  );

  const agendaSlotTitle = (slotId: string) => {
    if (extrasState.status !== "ready" && extrasState.status !== "partial") return "固定安排";
    return extrasState.data.slots.find((slot) => `${slot.ruleId}:${slot.slotId}:${slot.localStartDate}` === slotId)?.title ?? "固定安排";
  };
  const agendaState =
    agendaSelection?.kind === "overlap"
      ? {
          kind: "overlap" as const,
          title: agendaSelection.items.map((item) => agendaSlotTitle(item.key)).join(" / "),
          reason: "当前有多项固定安排重叠，请在固定安排中查看。",
        }
      : agendaSelection?.kind === "current"
        ? {
            kind: "appointment" as const,
            title: agendaSlotTitle(agendaSelection.items[0].key),
            reason: "当前固定安排进行中。",
          }
        : agendaSelection?.kind === "upcoming"
          ? {
              kind: "appointment" as const,
              title: agendaSlotTitle(agendaSelection.items[0].key),
              reason: `${agendaSelection.minutes} 分钟后开始。`,
            }
          : null;
  const missingDiaryAgenda = projection.status === "missing" ? agendaState : null;
  const nextActionState =
    currentLogicalDate !== date
      ? {
          kind: "stale-day" as const,
          title: `${date} 的清单`,
          reason: `当前仍显示 ${date}，不是当前逻辑日 ${currentLogicalDate}；切换后再生成下一步推荐。`,
          currentDate: currentLogicalDate,
        }
      : focusSession && focusSession.timer.date === date
        ? {
            kind: "focus" as const,
            title: focusSession.task.displayText || recoveredTask(focusSession.timer).displayText,
            reason: "专注会话仍在进行，可回到原计时器继续。",
          }
        : projection.status === "missing" && missingDiaryAgenda
          ? missingDiaryAgenda
          : projection.status !== "ready"
          ? {
              kind: "unsafe" as const,
              title: projection.status === "missing" ? "缺少当日日程" : projection.status === "ambiguous" ? "当日日程标题重复" : "日程结构需要核对",
              reason:
                projection.status === "missing"
                  ? "未找到唯一的「# 当日日程」章节，可查看固定安排；需要写任务时先创建当日日记。"
                  : projection.status === "ambiguous"
                    ? "发现多个「# 当日日程」章节，无法确定写入位置。"
                    : "任务与当日日程快照不一致或跨区，暂时只读。",
            }
          : agendaState
            ? agendaState
            : currentCandidate
          ? {
              kind: "candidate" as const,
              title: currentCandidate.row.task.displayText.replace(/🔄/g, "").trim(),
              reason:
                currentCandidate.key === candidateRows[0]?.key
                  ? currentCandidate.row.task.priority && currentCandidate.row.task.priority !== "p2"
                    ? `今天优先级 ${currentCandidate.row.task.priority.toUpperCase()} 的待办`
                    : "按今天的清单顺序"
                  : "你选择了另一件待办",
              canSwap: candidateRows.length > 1,
            }
          : {
              kind: "empty" as const,
              title: "暂无可推荐的日记任务",
              reason: "可以在「今天想完成」中新增任务，或先留点时间给自己。",
            };

  return (
    <>
    <NextActionCard
      state={nextActionState}
      disabled={busy}
      onFocusLocate={() => setFocusTimerOpen(true)}
      onSwitchDay={switchToCurrentDate}
      onStartFocus={() => {
        if (currentCandidate) {
          handleOpenFocusTimer(currentCandidate.row.task, {
            sha: readySnapshot.sha,
            locator: currentCandidate.row.locator,
          });
        }
      }}
      onSwap={swapCandidate}
      onSnooze={() => {
        if (currentCandidate) snoozeCandidate(currentCandidate.key);
      }}
    />
    <FixedAgenda state={extrasState} viewDate={date} nowMs={clockMs} access={scheduleAccess} refreshKey={extrasRefreshKey} />
    <Card className="farm-panel">
      <CardHeader className="pb-4 pt-1">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="farm-section-icon">
              <CalendarCheck2 className="size-5" strokeWidth={1.8} />
            </div>
            <div>
              <p className="farm-kicker mb-0.5">DAY PLAN</p>
              <CardTitle className="farm-display text-xl font-semibold text-[var(--farm-ink)]">今天想完成</CardTitle>
            </div>
          </div>
          {totalCount > 0 && (
            <div className="rounded-full bg-[var(--farm-green-soft)] px-3 py-1 text-xs font-semibold tabular-nums text-[var(--farm-green)]">
              {doneCount} / {totalCount}
            </div>
          )}
        </div>
        <p className="mt-2 font-mono text-[10px] tracking-[0.12em] text-[var(--farm-muted)]">{date}</p>

        {/* Progress bar */}
        {totalCount > 0 && (
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--farm-paper-deep)]">
            <motion.div
              className="h-full rounded-full bg-[var(--farm-green)]"
              initial={{ width: 0 }}
              animate={{ width: `${Math.round((doneCount / totalCount) * 100)}%` }}
              transition={{ duration: 0.5, ease: "easeOut" }}
            />
          </div>
        )}
      </CardHeader>

      <CardContent className="space-y-3">
        {focusRecoveryNotice}
        {pendingNotices}
        {errorNotice}

        {/* Task list */}
        {projection.status !== "ready" && (
          <p role="alert" className="farm-alert-error px-3 py-2 text-xs">
            日程结构需要核对：只显示可读内容，任务写入已暂停。请在 Obsidian 检查「# 当日日程」标题与原文。
          </p>
        )}
        {projection.status === "ready" && viewRows.length > 0 ? (
          <div>
          {viewRows.some((row) => !row.task.done) && (
          <ul className="space-y-0.5 -mx-2">
            {viewRows.filter((row) => !row.task.done).map(({task, originalIndex, locator}) => {
              const isSub = task.indentLevel > 0;
              const iconSize = isSub ? "w-5 h-5" : "w-6 h-6";
              const isRollover = task.displayText.includes("🔄");
              const cleanText = task.displayText.replace(/🔄/g, "").trim();
              const childCount = getTaskSubtreeSize(readySnapshot.tasks, originalIndex) - 1;
              const isFocusActive = activeFocusTask?.id === task.id;
              const isSubtaskTarget = activeSubtaskTask?.id === task.id;
              const rowKey = candidateKey(date, readySnapshot.sha, task, locator);
              const isSnoozedRow = activeSnoozedKeys.has(rowKey);

              return (
                <li key={task.id}>
                  <div
                    className="group/task relative"
                    style={{ marginLeft: `${task.indentLevel * 1.5}rem` }}
                  >
                    {/* Toggle and subtask actions are siblings to keep the HTML valid. */}
                    <div className="flex min-h-[3.5rem] w-full items-center rounded-xl transition-colors hover:bg-[var(--farm-green-soft)]/60">
                      <button
                        onClick={() =>
                          handleToggle(originalIndex, { sha: readySnapshot.sha, locator })
                        }
                        disabled={busy}
                        aria-label={task.done ? `标记「${task.displayText}」为未完成` : `标记「${task.displayText}」为已完成`}
                        className="flex min-h-[3.5rem] min-w-0 flex-1 touch-manipulation items-center gap-3 px-3 py-3 text-left disabled:opacity-50"
                      >
                      <motion.div
                        key={task.done ? "done" : "undone"}
                        initial={{ scale: 0.7, opacity: 0.6 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ type: "spring", stiffness: 400, damping: 15, duration: 0.25 }}
                        className="flex-shrink-0"
                      >
                        {task.done ? (
                          <CheckCircle2 className={`${iconSize} text-[var(--farm-green)]`} />
                        ) : (
                          <Circle className={`${iconSize} text-[var(--farm-line)]`} />
                        )}
                      </motion.div>
                      <span className="min-w-0 flex-1 text-base leading-relaxed">
                        <span
                          className={`transition-all duration-200 ${
                            task.done
                              ? "text-[var(--farm-faint)] line-through"
                              : isSub
                                ? "text-[var(--farm-text)]"
                                : "text-[var(--farm-ink)]"
                          }`}
                        >
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm, remarkMath]}
                            rehypePlugins={[
                              rehypeSanitize,
                              [rehypeKatex, { strict: false, throwOnError: false, output: "html" }],
                            ]}
                            components={{
                              p: ({ ...props}) => (
                                <span className="inline" {...props} />
                              ),
                              a: ({ ...props}) => (
                                <a
                                  className="text-[var(--farm-green)] underline-offset-2 hover:underline"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  {...props}
                                />
                              ),
                            }}
                          >
                            {cleanText.replace(/^- \[[x ]\] /, "")}
                          </ReactMarkdown>
                        </span>
                        {task.sourceIdeaId && (
                          <span className="ml-1.5 align-middle font-mono text-[10px] text-[var(--farm-muted)]">
                            #{task.sourceIdeaId.slice(-6)}
                          </span>
                        )}
                        {isRollover && (
                          <span className="farm-rollover-badge ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium">
                            延期
                          </span>
                        )}
                        {/* Priority badge */}
                        {task.priority && task.priority !== "p2" && (
                          <span
                            className="farm-priority-badge ml-1.5 align-middle"
                            data-priority={task.priority}
                          >
                            {task.priority.toUpperCase()}
                          </span>
                        )}
                        {/* Focus duration badge */}
                        {task.focusDuration && (
                          <span className="ml-1.5 align-middle rounded-full bg-[var(--farm-green-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--farm-green)]">
                            ⏱️{task.focusDuration}
                          </span>
                        )}
                      </span>

                      </button>

                      {/* Desktop actions stay compact until the row is hovered. */}
                      {task.indentLevel < 4 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateDraft(date, {
                              subtaskTarget: locator,
                              subText: "",
                            });
                            setDeleteConfirmFor(null);
                            setTaskMenuFor(null);
                          }}
                          disabled={busy}
                          aria-label={`为「${task.displayText}」添加子任务`}
                          className="mr-1 ml-auto hidden min-h-10 min-w-10 touch-manipulation rounded-lg p-2 text-[var(--farm-muted)] opacity-0 transition-all hover:bg-[var(--farm-paper-raised)] hover:text-[var(--farm-green)] disabled:opacity-30 group-hover/task:opacity-100 focus-visible:opacity-100 lg:block"
                          title="添加子任务"
                        >
                          <CornerDownRight className="w-4 h-4" />
                        </button>
                      )}

                      {isSnoozedRow && (
                        <button
                          type="button"
                          onClick={() => unsnoozeCandidate(rowKey)}
                          disabled={busy}
                          className="mr-1 min-h-10 rounded-lg px-2 text-xs text-[var(--farm-green)] underline disabled:opacity-50"
                        >
                          取消暂缓
                        </button>
                      )}

                      {/* Timer remains directly reachable on touch layouts. */}
                      {!task.done && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenFocusTimer(task, {
                              sha: readySnapshot.sha,
                              locator,
                            });
                          }}
                          disabled={busy}
                          aria-label={isFocusActive ? `继续「${task.displayText}」的计时` : `为「${task.displayText}」开始计时`}
                          className={`mr-1 ml-auto min-h-11 min-w-11 touch-manipulation rounded-lg p-2 transition-all hover:bg-[var(--farm-paper-raised)] hover:text-[var(--farm-green)] disabled:opacity-30 lg:ml-0 lg:min-h-10 lg:min-w-10 lg:opacity-0 lg:group-hover/task:opacity-100 lg:focus-visible:opacity-100 ${
                            isFocusActive
                              ? "bg-[var(--farm-green-soft)] text-[var(--farm-green)] opacity-100"
                              : "text-[var(--farm-muted)] opacity-65"
                          }`}
                          title={isFocusActive ? "继续计时" : "开始计时"}
                        >
                          <Timer className={`h-4 w-4 ${isFocusActive ? "animate-pulse" : ""}`} />
                        </button>
                      )}

                      {/* Delete action — desktop only; mobile uses the overflow menu. */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteConfirmFor((current) => current === task.id ? null : task.id);
                          setTaskMenuFor(null);
                        }}
                        disabled={busy}
                        aria-label={`删除「${task.displayText}」`}
                        aria-expanded={deleteConfirmFor === task.id}
                        aria-controls={`delete-task-${task.id}`}
                        className="mr-1 hidden min-h-10 min-w-10 touch-manipulation rounded-lg p-2 text-[var(--farm-muted)] opacity-0 transition-all hover:bg-[var(--farm-danger-bg)] hover:text-[var(--farm-danger)] disabled:opacity-30 group-hover/task:opacity-100 focus-visible:opacity-100 lg:block"
                        title="删除任务"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>

                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setTaskMenuFor((current) => current === task.id ? null : task.id);
                        }}
                        disabled={busy}
                        aria-label={`「${task.displayText}」的更多操作`}
                        aria-expanded={taskMenuFor === task.id}
                        aria-controls={`task-menu-${task.id}`}
                        className="mr-1 flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--farm-muted)] transition-colors hover:bg-[var(--farm-paper-raised)] hover:text-[var(--farm-ink)] disabled:opacity-30 lg:hidden"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </div>

                    <AnimatePresence>
                      {taskMenuFor === task.id && (
                        <motion.div
                          id={`task-menu-${task.id}`}
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          className="overflow-hidden lg:hidden"
                        >
                          <div className="mx-2 mb-2 flex items-center justify-end gap-2 rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper-deep)]/65 p-2">
                            {task.indentLevel < 4 && (
                              <button
                                type="button"
                                className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-[var(--farm-text)] hover:bg-[var(--farm-paper-raised)] disabled:opacity-30"
                                disabled={busy}
                                onClick={() => {
                                  updateDraft(date, {
                                    subtaskTarget: locator,
                                    subText: "",
                                  });
                                  setDeleteConfirmFor(null);
                                  setTaskMenuFor(null);
                                }}
                              >
                                <CornerDownRight className="h-4 w-4" />
                                添加子任务
                              </button>
                            )}
                            <button
                              type="button"
                              className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-[var(--farm-danger)] hover:bg-[var(--farm-danger-bg)] disabled:opacity-30"
                              disabled={busy}
                              onClick={() => {
                                setDeleteConfirmFor(task.id);
                                setTaskMenuFor(null);
                              }}
                            >
                              <Trash2 className="h-4 w-4" />
                              删除任务
                            </button>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* Destructive actions require a second, explicit click. */}
                    <AnimatePresence>
                      {deleteConfirmFor === task.id && (
                        <motion.div
                          id={`delete-task-${task.id}`}
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.18, ease: "easeInOut" }}
                          className="overflow-hidden"
                        >
                          <div className="mx-2 mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-[var(--farm-danger-line)] bg-[var(--farm-danger-bg)] px-3 py-2.5">
                            <p className="min-w-0 flex-1 text-sm text-[var(--farm-danger)]">
                              {childCount > 0
                                ? `将同时删除 ${childCount} 个子任务`
                                : "确定删除这个任务？"}
                            </p>
                            <div className="ml-auto flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setDeleteConfirmFor(null)}
                                disabled={busy || deletingTaskId === task.id}
                                className="min-h-9 rounded-lg px-3 text-xs font-medium text-[var(--farm-text)] transition-colors hover:bg-[var(--farm-paper-raised)] disabled:opacity-50"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleDeleteTask(task, {
                                    sha: readySnapshot.sha,
                                    locator,
                                  })
                                }
                                disabled={busy || deletingTaskId === task.id}
                                className="flex min-h-9 min-w-[4.5rem] items-center justify-center gap-1.5 rounded-lg bg-[var(--farm-danger)] px-3 text-xs font-semibold text-[var(--farm-paper-raised)] transition-opacity hover:opacity-90 disabled:opacity-60"
                              >
                                {deletingTaskId === task.id ? (
                                  <>
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    删除中...
                                  </>
                                ) : "删除"}
                              </button>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* Inline sub-task input — animated */}
                    <AnimatePresence>
                      {isSubtaskTarget && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.18, ease: "easeInOut" }}
                          style={{ overflow: "hidden" }}
                        >
                          <div
                            className="flex items-center gap-2 py-1 px-3"
                            style={{ marginLeft: `${1.5}rem` }}
                          >
                            <CornerDownRight className="h-4 w-4 flex-shrink-0 text-[var(--farm-line)]" />
                            <Input
                              placeholder="子任务..."
                              value={subText}
                              onChange={(e) => updateDraft(date, { subText: e.target.value })}
                              onKeyDown={(e) => handleSubKeyDown(e, task)}
                              onBlur={() => {
                                if (!subText.trim()) {
                                  updateDraft(date, { subtaskTarget: null, subText: "" });
                                }
                              }}
                              disabled={busy}
                              className="farm-input h-9 text-sm"
                              autoFocus
                            />
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => void handleAddSub(task)}
                              disabled={busy || !subText.trim()}
                              className="h-8 w-8 flex-shrink-0 text-[var(--farm-muted)] hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)]"
                              title="确认"
                            >
                              <Check className="w-4 h-4" />
                            </Button>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </li>
              );
            })}
          </ul>
          )}
          {viewRows.some((row) => row.task.done) && (
            <details className="mt-2 border-t border-[var(--farm-line)]/70 pt-2">
              <summary className="min-h-10 cursor-pointer text-sm text-[var(--farm-muted)]">
                已完成 · {viewRows.filter((row) => row.task.done).length}
              </summary>
              <ul className="mt-1 space-y-0.5 -mx-2">
                {viewRows.filter((row) => row.task.done).map(({task, originalIndex, locator}) => {
                  const cleanText = task.displayText.replace(/🔄/g, "").trim();
                  return (
                    <li key={task.id} className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm text-[var(--farm-muted)]">
                      <CheckCircle2 className="size-4 shrink-0 text-[var(--farm-green)]" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() =>
                          handleToggle(originalIndex, { sha: readySnapshot.sha, locator })
                        }
                        disabled={busy}
                        aria-label={`标记「${task.displayText}」为未完成`}
                        className="min-h-10 min-w-0 flex-1 text-left line-through disabled:opacity-50"
                      >
                        {cleanText}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
          {viewRows.every((row) => row.task.done) && (
            <p className="py-4 text-center text-sm text-[var(--farm-muted)]">清单上的事都完成了。</p>
          )}
          </div>
        ) : (
          <p className="py-6 text-center text-sm text-[var(--farm-muted)]">清单上的事都完成了。</p>
        )}

        {/* Add top-level task */}
        {projection.status === "ready" && (
        <div className="space-y-3 border-t border-[var(--farm-line)]/70 pt-4">
          <div className="flex items-center gap-3">
            <Input
              placeholder="添加任务..."
              value={newTask}
              onChange={(e) => updateDraft(date, { newTask: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleAddTask();
                }
              }}
              disabled={busy}
              className="farm-input h-11 text-base"
            />
            <Button
              onClick={handleAddTask}
              disabled={busy || !newTask.trim()}
              aria-label="添加新任务"
              className="farm-primary-button h-11 min-h-[44px] w-11 min-w-[44px] flex-shrink-0 p-0"
            >
              {acting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
            </Button>
          </div>

          <PriorityPicker
            value={taskPriority}
            onChange={(value) => updateDraft(date, { taskPriority: value })}
            disabled={busy}
          />
        </div>
        )}
        {projection.recentText && (
          <details className="farm-recent-panel mt-4 border-t border-[var(--farm-line)]/70 pt-3">
            <summary className="min-h-11 cursor-pointer text-sm font-semibold text-[var(--farm-ink)]">
              近期计划
            </summary>
            <p className="mt-2 whitespace-pre-line text-sm text-[var(--farm-muted)]">
              {projection.recentText}
            </p>
            <p className="mt-1 text-xs text-[var(--farm-muted)]">仅供回看，不计入今天的任务。</p>
          </details>
        )}
      </CardContent>
    </Card>
    {focusTimerModal}
    </>
  );
}
