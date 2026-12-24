export interface NextActionCandidate {
  key: string;
  priority: string;
  lineNumber: number;
  done: boolean;
}

export interface SnoozeRecord {
  snoozedUntil: number;
}

const PRIORITY_ORDER: Record<string, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };

function priorityRank(priority: string): number {
  return PRIORITY_ORDER[priority.toLowerCase()] ?? 4;
}

export function rankCandidates<T extends NextActionCandidate>(
  candidates: readonly T[],
  excludedKeys: ReadonlySet<string> = new Set(),
): T[] {
  return candidates
    .filter((candidate) => !candidate.done && !excludedKeys.has(candidate.key))
    .slice()
    .sort(
      (a, b) =>
        priorityRank(a.priority) - priorityRank(b.priority) ||
        a.lineNumber - b.lineNumber,
    );
}

export function isSnoozed(record: SnoozeRecord, nowMs: number): boolean {
  return nowMs < record.snoozedUntil;
}

export function candidateKey(
  date: string,
  sha: string,
  task: { taskId: string | null },
  locator: {
    lineNumber: number;
    indentLevel?: number;
    occurrence: number;
    text: string;
    parentText: string | null;
  },
): string {
  if (task.taskId) return `${date}:id:${task.taskId}`;
  return `${date}:${sha}:${locator.lineNumber}:${locator.indentLevel ?? 0}:${locator.occurrence}:${locator.text}:${locator.parentText ?? "null"}`;
}
