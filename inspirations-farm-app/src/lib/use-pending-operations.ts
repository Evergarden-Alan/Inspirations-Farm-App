"use client";

import { useCallback, useState } from "react";
import {
  PendingOperationRegistry,
  type OperationIntent,
  type OperationIntentInput,
} from "./pending-operation-registry";

export type { OperationIntent, OperationIntentInput };

export function usePendingOperations() {
  const [registry] = useState(() => new PendingOperationRegistry());
  const [pendingOperations, setPendingOperations] = useState<OperationIntent[]>(() =>
    registry.list()
  );

  const sync = useCallback(() => {
    setPendingOperations([...registry.list()]);
  }, [registry]);

  const acquire = useCallback(
    (input: OperationIntentInput) => registry.acquire(input),
    [registry]
  );

  const markPending = useCallback(
    (intent: OperationIntent) => {
      registry.markPending(intent);
      sync();
    },
    [registry, sync]
  );

  const release = useCallback(
    (intent: OperationIntent) => registry.release(intent),
    [registry]
  );

  const clear = useCallback(
    (operationId: string) => {
      registry.clear(operationId);
      sync();
    },
    [registry, sync]
  );

  const isReserved = useCallback(
    (intentKey: string) => registry.isReserved(intentKey),
    [registry]
  );

  return { pendingOperations, acquire, markPending, release, clear, isReserved };
}
