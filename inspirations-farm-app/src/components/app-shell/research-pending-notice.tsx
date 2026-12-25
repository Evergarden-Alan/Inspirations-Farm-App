"use client";

import Link from "next/link";
import { useState } from "react";
import { readResearchReceipt } from "@/lib/research-client";
import { toast } from "@/components/app-shell/toast";
import { useResearchPending, useResearchPendingRegistry } from "@/features/research/research-provider";
import { RESEARCH_PENDING_EVENT } from "@/features/research/pending-events";

export function ResearchPendingNotice() {
  const registry = useResearchPendingRegistry();
  const pending = useResearchPending().filter((record) => record.phase === "pending");
  const [checking, setChecking] = useState<string | null>(null);
  if (pending.length === 0) return null;

  async function verify(record: (typeof pending)[number]) {
    if (checking) return;
    setChecking(record.operationId);
    try {
      const receipt = await readResearchReceipt(`/api/research/operations/${encodeURIComponent(record.operationId)}`, {
        request: (url, init) => fetch(url, { ...init, credentials: "same-origin" }),
        signal: new AbortController().signal,
        budgetMs: 2000,
      });
      if (receipt.operationId === record.command.operationId && receipt.target === record.command.target
          && receipt.action === record.command.action && receipt.revision === record.command.expectedRevision + 1) {
        registry.resolve(record.operationId, receipt);
        window.dispatchEvent(new CustomEvent(RESEARCH_PENDING_EVENT, { detail: { operationId: record.operationId } }));
        toast.success("变更已确认");
      } else {
        toast.info("结果仍未确认，请稍后再核对");
      }
    } catch {
      toast.info("结果仍未确认，请稍后再核对");
    } finally {
      setChecking(null);
    }
  }

  return (
    <div className="farm-alert-error mb-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs" role="alert">
      <span>
        有 {pending.length} 条科研修改结果待确认；不会自动重试，也不覆盖草稿。
        <Link href="/discover?section=research" className="ml-2 underline">返回科研</Link>
      </span>
      <button
        type="button"
        disabled={checking !== null}
        onClick={() => void verify(pending[0])}
        className="min-h-9 underline disabled:opacity-50"
      >
        {checking ? "核对中…" : "核对结果"}
      </button>
    </div>
  );
}
