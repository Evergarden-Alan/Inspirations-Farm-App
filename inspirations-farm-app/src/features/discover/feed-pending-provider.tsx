"use client";

import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { FeedIntentRegistry, type FeedIntentRecord } from "./feed-intents";

const FeedPendingContext = createContext<FeedIntentRegistry | null>(null);

export function useFeedPendingRegistry(): FeedIntentRegistry {
  const registry = useContext(FeedPendingContext);
  if (!registry) throw new Error("useFeedPendingRegistry must be used within FeedPendingProvider");
  return registry;
}

export function useFeedPending(): FeedIntentRecord | null {
  const registry = useFeedPendingRegistry();
  return useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.getSnapshot(),
    () => null
  );
}

export function FeedPendingProvider({ children }: { children: React.ReactNode }) {
  const [registry] = useState(() => new FeedIntentRegistry());
  const value = useMemo(() => registry, [registry]);
  return <FeedPendingContext.Provider value={value}>{children}</FeedPendingContext.Provider>;
}
