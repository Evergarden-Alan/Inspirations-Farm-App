"use client";

import Link from "next/link";
import { useState } from "react";
import { postResearchCommand, readResearchReceipt, ResearchRequestError } from "@/lib/research-client";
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

  async function replay(record: (typeof pending)[number]) {
    if (checking) return;
    if (!window.confirm("已确认原操作未生效。按原操作编号和原内容重新提交一次？")) return;
    setChecking(record.operationId);
    try {
      const result = await postResearchCommand("/api/research/commands", record.command, {
        request: (url, init) => fetch(url, { ...init, credentials: "same-origin" }),
        signal: new AbortController().signal,
        budgetMs: 3000,
      });
      if (result.status === 200 && result.receipt) {
        registry.resolve(record.operationId, result.receipt);
        registry.forget(record.operationId);
        window.dispatchEvent(new CustomEvent(RESEARCH_PENDING_EVENT, { detail: { operationId: record.operationId } }));
        toast.success("变更已确认");
      } else {
        toast.info("操作仍未确认，请稍后再核对");
      }
    } catch (error) {
      if (error instanceof ResearchRequestError) toast.info("操作仍未确认，请稍后再核对");
      else toast.info("操作仍未确认，请稍后再核对");
    } finally {
      setChecking(null);
    }
  }

  return (
    <div className="farm-alert-error mb-3 space-y-2 px-3 py-2 text-xs" role="alert">
      <p>
        有 {pending.length} 条科研修改结果待确认；不会自动重试，也不覆盖草稿。
        <Link href="/discover?section=research" className="ml-2 underline">返回科研</Link>
      </p>
      <ul className="space-y-1">
        {pending.map((record) => (
          <li key={record.operationId} className="flex flex-wrap items-center justify-between gap-2" data-operation-id={record.operationId}>
            <span>{describe(record.command.target)}</span>
            <span className="flex items-center gap-3">
              <button
                type="button"
                disabled={checking !== null}
                onClick={() => void verify(record)}
                className="min-h-9 underline disabled:opacity-50"
              >
                {checking === record.operationId ? "核对中…" : "核对结果"}
              </button>
              <button
                type="button"
                disabled={checking !== null}
                onClick={() => void replay(record)}
                className="min-h-9 underline disabled:opacity-50"
              >
                按原编号重放
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function describe(target: string): string {
  if (target === "preferences") return "关注偏好";
  if (target.startsWith("object:")) return "主题或问题";
  return "材料阅读记录";
}
