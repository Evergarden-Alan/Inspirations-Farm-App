"use client";

import { createContext, useContext, useMemo, useState } from "react";
import { PendingOperationRegistry } from "@/lib/pending-operation-registry";

const PendingContext = createContext<PendingOperationRegistry | null>(null);

export function usePendingRegistry(): PendingOperationRegistry {
  const registry = useContext(PendingContext);
  if (!registry) throw new Error("usePendingRegistry must be used within PendingProvider");
  return registry;
}

/**
 * One registry per mounted workspace document. It outlives route changes and
 * is never a module-level singleton, so separate browser sessions do not share
 * drafts or locks.
 */
export function PendingProvider({ children }: { children: React.ReactNode }) {
  const [registry] = useState(() => new PendingOperationRegistry());
  const value = useMemo(() => registry, [registry]);
  return <PendingContext.Provider value={value}>{children}</PendingContext.Provider>;
}
