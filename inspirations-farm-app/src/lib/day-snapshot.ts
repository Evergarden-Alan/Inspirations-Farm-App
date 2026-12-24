import { parseTasks, type DailyTask } from "./markdown-utils";
import type { DailyJournal } from "./github";

export type DayStatus = "loading" | "missing" | "ready" | "error";

export interface DaySnapshot {
  date: string;
  status: DayStatus;
  path?: string;
  sha?: string;
  content?: string;
  tasks?: DailyTask[];
  error?: string;
}

export function expectedDailyPath(date: string): string {
  return `Journal/Daily/${date}.md`;
}

export function loadingDaySnapshot(date: string): DaySnapshot {
  return { date, status: "loading" };
}

export function errorDaySnapshot(date: string, error = "read-unavailable"): DaySnapshot {
  return { date, status: "error", error };
}

export function snapshotFromJournal(date: string, journal: DailyJournal): DaySnapshot {
  if (!journal.exists) return { date, status: "missing" };
  const path = expectedDailyPath(date);
  if (
    journal.path !== path ||
    typeof journal.sha !== "string" ||
    !/^[0-9a-f]{40}$/i.test(journal.sha) ||
    typeof journal.content !== "string"
  ) {
    return errorDaySnapshot(date, "snapshot-mismatch");
  }
  const content = journal.content;
  return {
    date,
    status: "ready",
    path,
    sha: journal.sha,
    content,
    tasks: journal.tasks ?? parseTasks(content),
  };
}

export function responseToDaySnapshot(date: string, payload: unknown): DaySnapshot {
  if (!payload || typeof payload !== "object") return errorDaySnapshot(date, "invalid-response");
  const data = payload as Record<string, unknown>;
  if (data.ok !== true) return errorDaySnapshot(date, "read-failed");
  if (data.exists === false) return { date, status: "missing" };
  if (data.exists !== true) return errorDaySnapshot(date, "invalid-response");
  const path = expectedDailyPath(date);
  if (
    data.path !== path ||
    typeof data.sha !== "string" ||
    !/^[0-9a-f]{40}$/i.test(data.sha) ||
    typeof data.content !== "string"
  ) {
    return errorDaySnapshot(date, "snapshot-mismatch");
  }
  const content = data.content;
  const tasks = Array.isArray(data.tasks) ? (data.tasks as DailyTask[]) : parseTasks(content);
  return { date, status: "ready", path, sha: data.sha, content, tasks };
}

export function isReadySnapshotFor(
  snapshot: DaySnapshot | null | undefined,
  viewDate: string,
): snapshot is DaySnapshot & {
  status: "ready";
  path: string;
  sha: string;
  content: string;
  tasks: DailyTask[];
} {
  return Boolean(
    snapshot &&
      snapshot.status === "ready" &&
      snapshot.date === viewDate &&
      snapshot.path === expectedDailyPath(viewDate) &&
      typeof snapshot.sha === "string" &&
      typeof snapshot.content === "string" &&
      Array.isArray(snapshot.tasks),
  );
}
