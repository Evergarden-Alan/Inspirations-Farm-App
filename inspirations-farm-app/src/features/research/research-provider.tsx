"use client";

import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { ResearchPendingRegistry, type PendingRecord } from "./pending";

const ResearchPendingContext = createContext<ResearchPendingRegistry | null>(null);

export function useResearchPendingRegistry(): ResearchPendingRegistry {
  const registry = useContext(ResearchPendingContext);
  if (!registry) throw new Error("useResearchPendingRegistry must be used within ResearchPendingProvider");
  return registry;
}

export function useResearchPending(): PendingRecord[] {
  const registry = useResearchPendingRegistry();
  return useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.unresolved(),
    () => [],
  );
}

export function ResearchPendingProvider({ children }: { children: React.ReactNode }) {
  const [registry] = useState(() => new ResearchPendingRegistry());
  const value = useMemo(() => registry, [registry]);
  return <ResearchPendingContext.Provider value={value}>{children}</ResearchPendingContext.Provider>;
}
