import type { OperationKind } from "./operation-engine";
import { createOperationId } from "./operation-id";

export interface OperationIntentInput {
  intentKey: string;
  kind: OperationKind;
  targetDate?: string | null;
  targetId?: string | null;
  draft?: string | null;
}

export interface OperationIntent {
  intentKey: string;
  operationId: string;
  kind: OperationKind;
  targetDate: string | null;
  targetId: string | null;
  draft: string | null;
}

/**
 * In-memory reservation for one user intent. A key stays reserved while the
 * request is in flight and after an unknown/pending result until verified.
 */
export class PendingOperationRegistry {
  private reserved = new Map<string, OperationIntent>();
  private pending: OperationIntent[] = [];

  acquire(input: OperationIntentInput): OperationIntent | null {
    if (this.reserved.has(input.intentKey)) return null;
    const intent: OperationIntent = {
      intentKey: input.intentKey,
      operationId: createOperationId(),
      kind: input.kind,
      targetDate: input.targetDate ?? null,
      targetId: input.targetId ?? null,
      draft: input.draft ?? null,
    };
    this.reserved.set(intent.intentKey, intent);
    return intent;
  }

  markPending(intent: OperationIntent): void {
    if (this.pending.some((record) => record.operationId === intent.operationId)) return;
    this.reserved.set(intent.intentKey, intent);
    this.pending = [...this.pending, intent];
  }

  release(intent: OperationIntent): void {
    if (this.pending.some((record) => record.operationId === intent.operationId)) return;
    const current = this.reserved.get(intent.intentKey);
    if (current?.operationId === intent.operationId) this.reserved.delete(intent.intentKey);
  }

  clear(operationId: string): void {
    const target = this.pending.find((record) => record.operationId === operationId);
    if (target) {
      const current = this.reserved.get(target.intentKey);
      if (current?.operationId === target.operationId) this.reserved.delete(target.intentKey);
    }
    this.pending = this.pending.filter((record) => record.operationId !== operationId);
  }

  isReserved(intentKey: string): boolean {
    return this.reserved.has(intentKey);
  }

  list(): OperationIntent[] {
    return this.pending;
  }
}
