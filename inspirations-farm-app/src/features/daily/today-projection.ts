import {
  createTaskLocator,
  nodeText,
  parseMarkdownAst,
  parseTasks,
  type DailyTask,
  type DailyTaskLocator,
} from "@/lib/markdown-utils";
import { dailySections, type SectionRange } from "@/lib/daily-sections";

export type ProjectionStatus = "ready" | "missing" | "ambiguous" | "unsafe";

export interface ProjectionRow {
  task: DailyTask;
  originalIndex: number;
  locator: DailyTaskLocator;
}

export interface TodayProjection {
  status: ProjectionStatus;
  rows: ProjectionRow[];
  leaves: ProjectionRow[];
  doneCount: number;
  recentText: string;
}

function sliceLines(content: string, range: SectionRange | undefined): string {
  if (!range) return "";
  return content.split("\n").slice(range.start, range.end).join("\n");
}

function plainText(markdown: string): string {
  if (!markdown.trim()) return "";
  const root = parseMarkdownAst(markdown) as unknown as {
    children: Array<{ type: string; depth?: number; children?: unknown[]; value?: string }>;
  };
  return root.children
    .map((child) => nodeText(child).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function taskMatchesLine(task: DailyTask, fresh: DailyTask | undefined): boolean {
  if (!fresh) return false;
  return (
    fresh.lineNumber === task.lineNumber &&
    fresh.text === task.text &&
    fresh.done === task.done &&
    fresh.taskId === task.taskId &&
    fresh.indentLevel === task.indentLevel
  );
}

export function projectToday(content: string, tasks: DailyTask[]): TodayProjection {
  const sections = dailySections(content);
  const schedule = sections.schedule;
  const normalizedContent = content.replace(/\r\n?/g, "\n");
  const recentText = sections.recent.status === "ready"
    ? plainText(sliceLines(normalizedContent, sections.recent.range))
    : "";

  if (schedule.status !== "ready" || !schedule.range) {
    return {
      status: schedule.status === "ambiguous" ? "ambiguous" : "missing",
      rows: [],
      leaves: [],
      doneCount: 0,
      recentText,
    };
  }

  const freshTasks = parseTasks(normalizedContent);
  for (const task of tasks) {
    const fresh = freshTasks.find((candidate) => candidate.lineNumber === task.lineNumber);
    if (!taskMatchesLine(task, fresh)) {
      return { status: "unsafe", rows: [], leaves: [], doneCount: 0, recentText };
    }
  }
  if (freshTasks.length !== tasks.length) {
    return { status: "unsafe", rows: [], leaves: [], doneCount: 0, recentText };
  }

  const seenIds = new Set<string>();
  for (const task of tasks) {
    if (!task.taskId) continue;
    if (seenIds.has(task.taskId)) {
      return { status: "unsafe", rows: [], leaves: [], doneCount: 0, recentText };
    }
    seenIds.add(task.taskId);
  }

  const rows: ProjectionRow[] = tasks
    .map((task, originalIndex) => ({
      task,
      originalIndex,
      locator: createTaskLocator(task, tasks),
    }))
    .filter(
      (row) =>
        row.task.lineNumber >= schedule.range!.start &&
        row.task.lineNumber < schedule.range!.end,
    );

  const rowIds = new Set(rows.map((row) => row.task.id));
  const rowTasks = new Map(rows.map((row) => [row.task.id, row.task]));
  for (const task of tasks) {
    const inRows = rowTasks.has(task.id);
    if (task.parentId !== null) {
      const parentInRows = rowTasks.has(task.parentId);
      if (inRows !== parentInRows) {
        return { status: "unsafe", rows: [], leaves: [], doneCount: 0, recentText };
      }
    }
    if (!inRows && task.parentId === null && task.indentLevel > 0) {
      return { status: "unsafe", rows: [], leaves: [], doneCount: 0, recentText };
    }
  }

  for (const row of rows) {
    if (row.task.parentId === null) {
      if (row.task.indentLevel > 0) {
        return { status: "unsafe", rows: [], leaves: [], doneCount: 0, recentText };
      }
      continue;
    }
    if (!rowIds.has(row.task.parentId)) {
      return { status: "unsafe", rows: [], leaves: [], doneCount: 0, recentText };
    }
  }

  const parentIds = new Set(
    rows.map((row) => row.task.parentId).filter((id): id is number => id !== null),
  );
  const leaves = rows.filter((row) => !parentIds.has(row.task.id));
  const doneCount = leaves.filter((row) => row.task.done).length;

  return { status: "ready", rows, leaves, doneCount, recentText };
}
