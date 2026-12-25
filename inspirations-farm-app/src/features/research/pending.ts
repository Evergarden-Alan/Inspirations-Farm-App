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

export function newPaperOperationId(create: () => string): string {
  return create();
}
