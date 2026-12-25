"use client";

import { useEffect } from "react";
import { useResearchDraftStore } from "@/features/research/draft-provider";
import { useResearchPendingRegistry } from "@/features/research/research-provider";

/** Clears in-memory research drafts and pending references when signing out. */
export function LogoutClear() {
  const drafts = useResearchDraftStore();
  const pending = useResearchPendingRegistry();
  useEffect(() => {
    function onSubmit(event: SubmitEvent) {
      const form = event.target;
      if (form instanceof HTMLFormElement && form.getAttribute("action") === "/api/auth/logout") {
        drafts.clearAll();
        pending.clearAll();
      }
    }
    document.addEventListener("submit", onSubmit, true);
    return () => document.removeEventListener("submit", onSubmit, true);
  }, [drafts, pending]);
  return null;
}
