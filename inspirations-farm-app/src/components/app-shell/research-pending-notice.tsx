"use client";

import Link from "next/link";
import { useState } from "react";
import { postResearchCommand, readResearchReceipt, ResearchRequestError } from "@/lib/research-client";
import { toast } from "@/components/app-shell/toast";
import { useResearchPending, useResearchPendingRegistry } from "@/features/research/research-provider";
import {
  RESEARCH_PENDING_EVENT,
  RESEARCH_REPLAY_REJECTED_EVENT,
} from "@/features/research/pending-events";
import {
  classifyCommandResult,
  rememberResolvedRefresh,
} from "@/features/research/pending";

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
        rememberResolvedRefresh(registry, record, receipt);
        registry.resolve(record.operationId, receipt);
        registry.forget(record.operationId);
        window.dispatchEvent(new CustomEvent(RESEARCH_PENDING_EVENT, { detail: { operationId: record.operationId, target: record.command.target } }));
        toast.success("变更已确认");
      } else {
        toast.info("结果仍未确认，请稍后再核对");
      }
    } catch (error) {
      // A 404 receipt lookup only means the server has not recorded this operation;
      // it is not proof of failure, so the target stays locked until an explicit replay.
      if (error instanceof ResearchRequestError && error.status === 404) {
        toast.info("服务端查不到回执；请确认后按原编号重放或稍后再核对");
      } else {
        toast.info("结果仍未确认，请稍后再核对");
      }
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
      const classification = classifyCommandResult(
        result.status === 200 && result.receipt
          ? { status: 200, receipt: result.receipt }
          : { status: result.status, code: result.code },
      );
      if (classification.kind === "ok") {
        rememberResolvedRefresh(registry, record, classification.receipt);
        registry.resolve(record.operationId, classification.receipt);
        registry.forget(record.operationId);
        window.dispatchEvent(new CustomEvent(RESEARCH_PENDING_EVENT, {
          detail: { operationId: record.operationId, target: record.command.target },
        }));
        toast.success("变更已确认");
        return;
      }
      if (classification.kind === "conflict" || classification.kind === "operation_conflict"
          || classification.kind === "rejected") {
        const draft = record.draft;
        registry.release(record.operationId);
        registry.forget(record.operationId);
        window.dispatchEvent(new CustomEvent(RESEARCH_REPLAY_REJECTED_EVENT, {
          detail: {
            operationId: record.operationId,
            target: record.command.target,
            command: record.command,
            code: classification.code,
            kind: classification.kind,
            draft,
          },
        }));
        toast.info(classification.kind === "conflict"
          ? "原操作已明确被拒绝，请重新读取并比较后再保存"
          : classification.kind === "operation_conflict"
            ? "操作编号冲突，已释放待确认"
            : "原操作被拒绝，已释放待确认");
        return;
      }
      toast.info("操作仍未确认，请稍后再核对");
    } catch {
      toast.info("操作仍未确认，请稍后再核对");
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

export function replayCommandFromRecord(record: { command: unknown; draft?: string }): string | undefined {
  if (record.command && typeof record.command === "object" && "operationId" in record.command) {
    return String((record.command as { operationId: unknown }).operationId);
  }
  return undefined;
}
