import type { ResearchCommand, ResearchReceipt } from "@/lib/research-contract";

export type PendingPhase = "sending" | "pending" | "resolved";

export interface PendingRecord {
  operationId: string;
  command: ResearchCommand;
  phase: PendingPhase;
  draft?: string;
  receipt?: ResearchReceipt;
  code?: string;
}

type Listener = () => void;

/**
 * Workspace-scoped in-memory registry for research commands.
 * Locked per target so the same work/preferences/object cannot be mutated by two tabs
 * of this document at once. Records are never persisted or prefetched.
 */
export class ResearchPendingRegistry {
  generation = 1;
  private records = new Map<string, PendingRecord>();
  private listeners = new Set<Listener>();
  private seq = 0;
  private cached: PendingRecord[] = [];
  private cachedUnresolved: PendingRecord[] = [];

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  snapshot(): PendingRecord[] {
    return this.cached;
  }

  forTarget(target: string): PendingRecord[] {
    return this.snapshot().filter((r) => r.command.target === target && r.phase !== "resolved");
  }

  activeForTarget(target: string): PendingRecord | null {
    const active = this.snapshot().find((r) => r.command.target === target && (r.phase === "sending" || r.phase === "pending"));
    return active ?? null;
  }

  reserve(command: ResearchCommand, draft?: string): PendingRecord | null {
    if (this.records.has(command.operationId)) return null;
    if (this.activeForTarget(command.target)) return null;
    const record: PendingRecord = { operationId: command.operationId, command, phase: "sending", draft };
    this.records.set(command.operationId, record);
    this.seq++;
    this.publish();
    return record;
  }

  markPending(operationId: string, draft?: string): void {
    const record = this.records.get(operationId);
    if (!record) return;
    this.records.set(operationId, { ...record, phase: "pending", draft: draft ?? record.draft });
    this.publish();
  }

  resolve(operationId: string, receipt: ResearchReceipt): void {
    const record = this.records.get(operationId);
    if (!record) return;
    this.records.set(operationId, {
      ...record,
      phase: "resolved",
      receipt,
      draft: undefined,
      command: withoutNoteText(record.command),
    });
    this.publish();
  }

  forget(operationId: string): void {
    if (!this.records.delete(operationId)) return;
    this.publish();
  }

  release(operationId: string): void {
    if (!this.records.delete(operationId)) return;
    this.publish();
  }

  unresolved(): PendingRecord[] {
    return this.cachedUnresolved;
  }

  clearAll(): void {
    this.generation++;
    this.records.clear();
    this.publish();
  }

  private publish(): void {
    this.cached = [...this.records.values()].sort((a, b) => a.operationId.localeCompare(b.operationId));
    this.cachedUnresolved = this.cached.filter((r) => r.phase !== "resolved");
    for (const listener of this.listeners) listener();
  }
}

function withoutNoteText(command: ResearchCommand): ResearchCommand {
  if (command.action !== "checkpoint") return command;
  const payload = { ...command.payload };
  if ("text" in payload) payload.text = "";
  if ("locator" in payload) payload.locator = "";
  return { ...command, payload };
}

export type CommandResultInput = {
  status?: number;
  code?: string;
  receipt?: ResearchReceipt;
} | null | undefined;

export type CommandClassification =
  | { kind: "ok"; receipt: ResearchReceipt }
  | { kind: "conflict"; code: string }
  | { kind: "operation_conflict"; code: string }
  | { kind: "rejected"; code: string }
  | { kind: "unknown"; code: string };

const DEFINITE_REJECTION_CODES = new Set([
  "INVALID_INPUT",
  "NOT_FOUND",
  "TOO_LARGE",
  "RESEARCH_WRITE_DISABLED",
  "RESEARCH_DISABLED",
]);

/** Shared result classification for first submissions and original-id replays. */
export function classifyCommandResult(input: CommandResultInput): CommandClassification {
  if (!input) return { kind: "unknown", code: "PENDING" };
  const { status, code = "PENDING", receipt } = input;
  if (status === 200 && receipt) return { kind: "ok", receipt };
  if (status === 200 && !receipt) return { kind: "unknown", code: "PENDING" };
  if (code === "REVISION_CONFLICT" || code === "SNAPSHOT_CHANGED") return { kind: "conflict", code };
  if (code === "OPERATION_CONFLICT") return { kind: "operation_conflict", code };
  if (status !== undefined && status >= 400 && status < 500) {
    return { kind: "rejected", code };
  }
  if (status === 503 && DEFINITE_REJECTION_CODES.has(code)) {
    return { kind: "rejected", code };
  }
  return { kind: "unknown", code: code === "PENDING" && status !== undefined ? "RESEARCH_UNAVAILABLE" : code };
}

export interface ResolvedRefreshInfo {
  target: string;
  operationId: string;
  command: ResearchCommand | null;
}

const resolvedRefresh = new Map<string, ResolvedRefreshInfo>();

export function takeResolvedRefresh(registry: ResearchPendingRegistry, operationId: string): ResolvedRefreshInfo | null {
  if (registry.generation === 0) return null;
  const record = registry.snapshot().find((r) => r.operationId === operationId);
  if (record) {
    return { target: record.command.target, operationId, command: record.command };
  }
  return resolvedRefresh.get(`${registry.generation}:${operationId}`) ?? null;
}

export function rememberResolvedRefresh(registry: ResearchPendingRegistry, record: PendingRecord, resolved: ResearchReceipt): void {
  resolvedRefresh.set(`${registry.generation}:${record.operationId}`, {
    target: record.command.target,
    operationId: record.operationId,
    command: record.command,
  });
  if (resolved) return;
}

export function newPaperOperationId(create: () => string): string {
  return create();
}
