"use client";

import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { SchedulePendingRegistry, type SchedulePendingRecord } from "./schedule-pending";

const SchedulePendingContext = createContext<SchedulePendingRegistry | null>(null);

export function useSchedulePendingRegistry(): SchedulePendingRegistry {
  const registry = useContext(SchedulePendingContext);
  if (!registry) throw new Error("useSchedulePendingRegistry must be used within SchedulePendingProvider");
  return registry;
}

export function useSchedulePending(): SchedulePendingRecord[] {
  const registry = useSchedulePendingRegistry();
  return useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.snapshot(),
    () => [],
  );
}

export function SchedulePendingProvider({ children }: { children: React.ReactNode }) {
  const [registry] = useState(() => new SchedulePendingRegistry());
  const value = useMemo(() => registry, [registry]);
  return <SchedulePendingContext.Provider value={value}>{children}</SchedulePendingContext.Provider>;
}
