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

export type ScheduleReplayClassification =
  | { kind: "ok"; state: string }
  | { kind: "rejected"; code: string }
  | { kind: "unknown"; code: string };

const DEFINITE_SCHEDULE_REJECTIONS = new Set([
  "INVALID_COMMAND",
  "INVALID_INPUT",
  "RULE_EXISTS",
  "RULE_NOT_FOUND",
  "RULE_MISMATCH",
  "TARGET_MISSING",
  "SLOT_STARTED",
  "FUTURE_VERSION_EXISTS",
  "AFFECTED_EXCEPTIONS_REQUIRE_CONFIRM",
  "STALE_REVISION",
  "OPERATION_ID_CONFLICT",
  "SCHEDULE_WRITE_DISABLED",
  "TOO_LARGE",
]);

/** Shared classification for original-id schedule replays; unknown results stay pending. */
export function classifyScheduleReplay(
  result: { status: number; data: Record<string, unknown> } | null | undefined,
): ScheduleReplayClassification {
  if (!result) return { kind: "unknown", code: "PENDING" };
  const code = typeof result.data.code === "string" ? result.data.code : "";
  if (result.status === 200 && (result.data.state === "committed" || result.data.state === "duplicate")) {
    return { kind: "ok", state: String(result.data.state) };
  }
  if (result.status === 409 || result.status === 400 || result.status === 413) {
    return { kind: "rejected", code: code || "CONFLICT" };
  }
  if (result.status === 503 && DEFINITE_SCHEDULE_REJECTIONS.has(code)) {
    return { kind: "rejected", code };
  }
  return { kind: "unknown", code: code || "PENDING" };
}

export function newScheduleOperationId(): string {
  return createOperationId();
}
