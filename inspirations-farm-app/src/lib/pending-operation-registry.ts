import type { OperationKind } from "./operation-engine";
import { createOperationId } from "./operation-id";

export interface OperationIntentInput {
  intentKey: string;
  kind: OperationKind;
  targetDate?: string | null;
  targetId?: string | null;
  draft?: string | null;
  owner?: string | null;
}

export interface OperationIntent {
  intentKey: string;
  operationId: string;
  kind: OperationKind;
  targetDate: string | null;
  targetId: string | null;
  draft: string | null;
  owner: string | null;
}

/**
 * In-memory reservation for one user intent. A key stays reserved while the
 * request is in flight and after an unknown/pending result until verified.
 */
export type OperationPhase = "sending" | "pending";

export interface OperationSnapshot extends OperationIntent {
  phase: OperationPhase;
}

type Listener = () => void;

/**
 * In-memory reservation for one user intent. A key stays reserved while the
 * request is in flight and after an unknown/pending result until verified.
 * The instance is created per workspace (never a module-level server singleton)
 * so unrelated browser sessions never share drafts or locks.
 */
export class PendingOperationRegistry {
  private reserved = new Map<string, OperationIntent>();
  private pending: OperationIntent[] = [];
  private listeners = new Set<Listener>();
  private snapshot: OperationSnapshot[] = [];

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): OperationSnapshot[] {
    return this.snapshot;
  }

  private publish(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  private buildSnapshot(): OperationSnapshot[] {
    const pendingIds = new Set(this.pending.map((record) => record.operationId));
    return [...this.reserved.values()].map((intent) => ({
      ...intent,
      phase: pendingIds.has(intent.operationId) ? "pending" : "sending",
    }));
  }

  acquire(input: OperationIntentInput): OperationIntent | null {
    if (this.reserved.has(input.intentKey)) return null;
    const intent: OperationIntent = {
      intentKey: input.intentKey,
      operationId: createOperationId(),
      kind: input.kind,
      targetDate: input.targetDate ?? null,
      targetId: input.targetId ?? null,
      draft: input.draft ?? null,
      owner: input.owner ?? null,
    };
    this.reserved.set(intent.intentKey, intent);
    this.publish();
    return intent;
  }

  markPending(intent: OperationIntent): void {
    const current = this.reserved.get(intent.intentKey);
    if (current?.operationId !== intent.operationId) return;
    if (this.pending.some((record) => record.operationId === intent.operationId)) return;
    this.pending = [...this.pending, intent];
    this.publish();
  }

  release(intent: OperationIntent): void {
    if (this.pending.some((record) => record.operationId === intent.operationId)) return;
    const current = this.reserved.get(intent.intentKey);
    if (current?.operationId === intent.operationId) {
      this.reserved.delete(intent.intentKey);
      this.publish();
    }
  }

  clear(operationId: string): void {
    let changed = false;
    const target = this.pending.find((record) => record.operationId === operationId);
    if (target) {
      const current = this.reserved.get(target.intentKey);
      if (current?.operationId === target.operationId) this.reserved.delete(target.intentKey);
      changed = true;
    }
    // Also allow clearing an in-flight reservation by operation id.
    for (const [key, intent] of this.reserved) {
      if (intent.operationId === operationId) {
        this.reserved.delete(key);
        changed = true;
      }
    }
    const nextPending = this.pending.filter((record) => record.operationId !== operationId);
    if (nextPending.length !== this.pending.length) changed = true;
    this.pending = nextPending;
    if (changed) this.publish();
  }

  isReserved(intentKey: string): boolean {
    return this.reserved.has(intentKey);
  }

  list(): OperationIntent[] {
    return this.pending;
  }
}

export function pendingOriginRoute(intent: Pick<OperationIntent, "kind" | "intentKey">): string | null {
  if (intent.intentKey.startsWith("capture-sheet:")) return null;
  if (intent.kind === "addNote" || intent.kind === "attachImage") return "/jottings";
  if (
    intent.kind === "createInspiration" ||
    intent.kind === "appendInspirationPatch" ||
    intent.kind === "setInspirationStatus" ||
    intent.kind === "deleteInspiration" ||
    intent.kind === "pushIdeaToDaily"
  ) {
    return "/inspirations";
  }
  if (
    intent.kind === "addTask" ||
    intent.kind === "addSubtask" ||
    intent.kind === "setTaskDone" ||
    intent.kind === "deleteTask" ||
    intent.kind === "saveFocusSession" ||
    intent.kind === "createDaily"
  ) {
    return "/";
  }
  return null;
}
