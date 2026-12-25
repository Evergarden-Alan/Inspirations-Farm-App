"use client";

import { createOperationId } from "@/lib/operation-id";

export type FeedIntentAction = "save" | "read" | "intent" | "position";

export interface FeedIntentRecord {
  itemId: string;
  operationId: string;
  action: FeedIntentAction;
  value: unknown;
  baseRevision: number;
  sourceRevision: number;
  phase: "sending" | "pending";
}

export interface FeedIntentInput {
  itemId: string;
  action: FeedIntentAction;
  value: unknown;
  baseRevision: number;
  sourceRevision: number;
}

type Listener = () => void;

/**
 * One feed write reservation per workspace document. A record stays reserved
 * while sending and after an unknown result until verified; it is independent
 * of the Git operation registry and never blocks journal, capture or reads.
 */
export class FeedIntentRegistry {
  private current: FeedIntentRecord | null = null;
  private listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): FeedIntentRecord | null {
    return this.current;
  }

  /** Synchronous reservation before any await so double clicks cannot send twice. */
  reserve(input: FeedIntentInput): FeedIntentRecord | null {
    if (this.current) return null;
    const operationId = createOperationId().replace(/-/g, "").slice(0, 48);
    this.current = { ...input, operationId, phase: "sending" };
    this.publish();
    return this.current;
  }

  markPending(operationId: string): void {
    if (!this.current || this.current.operationId !== operationId) return;
    this.current = { ...this.current, phase: "pending" };
    this.publish();
  }

  release(operationId: string): void {
    if (!this.current || this.current.operationId !== operationId) return;
    this.current = null;
    this.publish();
  }

  clear(operationId: string): void {
    if (!this.current || this.current.operationId !== operationId) return;
    this.current = null;
    this.publish();
  }

  private publish(): void {
    for (const listener of this.listeners) listener();
  }
}
