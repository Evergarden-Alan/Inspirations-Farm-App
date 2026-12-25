"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "@/components/app-shell/toast";
import { useSchedulePending, useSchedulePendingRegistry } from "@/features/daily/schedule-pending-provider";
import { getScheduleOperation, postScheduleCommand } from "@/lib/schedule-client";
import { classifyScheduleReplay } from "@/features/daily/schedule-pending";

/** Keeps an unconfirmed schedule command visible across routes. Never resends automatically. */
export function SchedulePendingNotice() {
  const registry = useSchedulePendingRegistry();
  const pending = useSchedulePending();
  const [checking, setChecking] = useState<string | null>(null);
  if (pending.length === 0) return null;

  async function verify(operationId: string) {
    if (checking) return;
    setChecking(operationId);
    try {
      const result = await getScheduleOperation(operationId, {
        request: (url, init) => fetch(url, { ...init, credentials: "same-origin" }),
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      if (result.status === 200 && result.data.state === "committed") {
        registry.clear(operationId);
        window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
        toast.success("固定安排变更已确认");
      } else if (result.status === 404 && result.data.state === "pending_verification") {
        toast.info("服务端没有这条回执；确认未生效后可选择按原编号重试");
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
    if (!window.confirm("确认服务端没有原回执。按原操作编号重试一次？")) return;
    setChecking(record.operationId);
    try {
      const result = await postScheduleCommand(record.path, record.command, {
        request: (url, init) => fetch(url, { ...init, credentials: "same-origin" }),
        signal: new AbortController().signal,
        budgetMs: 3000,
      });
      const classification = classifyScheduleReplay(result);
      if (classification.kind === "ok") {
        registry.clear(record.operationId);
        window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
        toast.success("固定安排变更已确认");
      } else if (classification.kind === "rejected") {
        registry.clear(record.operationId);
        window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
        toast.info("原操作被明确拒绝，已释放待确认；请重新读取后再修改");
      } else {
        toast.info("操作仍未确认，请稍后再核对");
      }
    } catch {
      toast.info("操作仍未确认，请稍后再核对");
    } finally {
      setChecking(null);
    }
  }

  return (
    <div className="farm-alert-error mb-3 space-y-2 px-3 py-2 text-xs" role="alert">
      <p>
        有 {pending.length} 条固定安排修改待确认；不会自动重试。
        <Link href="/" className="ml-2 underline">返回今日核对</Link>
      </p>
      <ul className="space-y-1">
        {pending.map((record) => (
          <li key={record.operationId} data-operation-id={record.operationId} className="flex flex-wrap items-center justify-between gap-2">
            <span>固定安排修改</span>
            <span className="flex items-center gap-3">
              <button
                type="button"
                disabled={checking !== null}
                onClick={() => void verify(record.operationId)}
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
                按原编号重试
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
