"use client";

import { createOperationId } from "@/lib/operation-id";

export interface SchedulePendingRecord {
  operationId: string;
  target: string;
  command: Record<string, unknown>;
  path: string;
  phase: "sending" | "pending";
}

type Listener = () => void;

/** Workspace-scoped schedule command reservations; survives route changes for verification. */
export class SchedulePendingRegistry {
  private records = new Map<string, SchedulePendingRecord>();
  private listeners = new Set<Listener>();
  private cached: SchedulePendingRecord[] = [];

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  snapshot(): SchedulePendingRecord[] {
    return this.cached;
  }

  hasActive(): boolean {
    return this.cached.length > 0;
  }

  reserve(operationId: string, target: string, command: Record<string, unknown>, path = "/api/schedule-rules"): SchedulePendingRecord | null {
    if (this.records.has(operationId)) return null;
    if (this.cached.some((record) => record.target === target)) return null;
    const record: SchedulePendingRecord = { operationId, target, command, path, phase: "sending" };
    this.records.set(operationId, record);
    this.publish();
    return record;
  }

  markPending(operationId: string): void {
    const record = this.records.get(operationId);
    if (!record) return;
    this.records.set(operationId, { ...record, phase: "pending" });
    this.publish();
  }

  clear(operationId: string): void {
    if (!this.records.delete(operationId)) return;
    this.publish();
  }

  clearAll(): void {
    this.records.clear();
    this.publish();
  }

  private publish(): void {
    this.cached = [...this.records.values()].sort((a, b) => a.operationId.localeCompare(b.operationId));
    for (const listener of this.listeners) listener();
  }
}

export function newScheduleOperationId(): string {
  return createOperationId();
}
