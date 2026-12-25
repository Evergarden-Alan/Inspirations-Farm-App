"use client";

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ResearchDraftStore } from "./draft-store";
import type { DraftMap } from "./reading-model";
import { useResearchPending } from "./research-provider";

const ResearchDraftContext = createContext<ResearchDraftStore | null>(null);

export function useResearchDraftStore(): ResearchDraftStore {
  const store = useContext(ResearchDraftContext);
  if (!store) throw new Error("useResearchDraftStore must be used within ResearchDraftProvider");
  return store;
}

export function useResearchDrafts(): DraftMap {
  const store = useResearchDraftStore();
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.snapshot(),
    () => ({}),
  );
}

export function ResearchDraftProvider({ children }: { children: React.ReactNode }) {
  const [store] = useState(() => new ResearchDraftStore());
  const value = useMemo(() => store, [store]);
  const drafts = useResearchDraftsFrom(store);
  const pending = useResearchPending();
  const hasDirty = Object.values(drafts).some((entry) => entry.dirty);
  const hasPending = pending.length > 0;
  useEffect(() => {
    if (!hasDirty && !hasPending) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasDirty, hasPending]);
  return <ResearchDraftContext.Provider value={value}>{children}</ResearchDraftContext.Provider>;
}

function useResearchDraftsFrom(store: ResearchDraftStore): DraftMap {
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.snapshot(),
    () => ({}),
  );
}
