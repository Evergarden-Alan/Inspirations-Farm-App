"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { usePendingRegistry } from "@/components/app-shell/pending-provider";
import {
  type OperationIntent,
  type OperationIntentInput,
  type OperationSnapshot,
} from "./pending-operation-registry";

export type { OperationIntent, OperationIntentInput, OperationSnapshot };

const EMPTY_SNAPSHOT: OperationSnapshot[] = [];

export function usePendingOperations() {
  const registry = usePendingRegistry();
  const snapshot = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.getSnapshot(),
    () => EMPTY_SNAPSHOT
  );
  const pendingOperations = useMemo(
    () => snapshot.filter((record) => record.phase === "pending"),
    [snapshot]
  );

  const acquire = useCallback(
    (input: OperationIntentInput) => registry.acquire(input),
    [registry]
  );

  const markPending = useCallback(
    (intent: OperationIntent) => registry.markPending(intent),
    [registry]
  );

  const release = useCallback(
    (intent: OperationIntent) => registry.release(intent),
    [registry]
  );

  const clear = useCallback(
    (operationId: string) => registry.clear(operationId),
    [registry]
  );

  const isReserved = useCallback(
    (intentKey: string) => registry.isReserved(intentKey),
    [registry]
  );

  return {
    pendingOperations,
    activeOperations: snapshot,
    acquire,
    markPending,
    release,
    clear,
    isReserved,
  };
}
