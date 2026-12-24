"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePendingOperations } from "@/lib/use-pending-operations";
import { pendingOriginRoute } from "@/lib/pending-operation-registry";
import { useTextCapture } from "@/features/capture/use-text-capture";

/**
 * Shows one verification entry when an operation is pending while its
 * originating page is not mounted, so users can return to the original
 * entry point without duplicating notices on the origin page itself.
 */
export function PendingRouteNotice() {
  const pathname = usePathname();
  const { open } = useTextCapture();
  const { pendingOperations: allPending } = usePendingOperations();
  const captureOwned = allPending.filter((operation) =>
    operation.owner?.startsWith("capture-sheet:")
  );
  const otherPending = allPending.filter(
    (operation) => !operation.owner?.startsWith("capture-sheet:")
  );
  const remotePending = otherPending.filter((operation) => {
    const origin = pendingOriginRoute(operation);
    return origin !== null && origin !== pathname;
  });
  const visible = [...(open ? [] : captureOwned), ...remotePending];
  if (visible.length === 0) return null;

  return (
    <div className="mb-4 space-y-2">
      {visible.map((operation) => {
        if (operation.owner?.startsWith("capture-sheet:")) {
          return (
            <div key={operation.operationId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper)] px-4 py-2 text-xs text-[var(--farm-ink)]" role="status">
              <span>
                {operation.targetDate
                  ? `原日期 ${operation.targetDate} 结果待确认`
                  : "灵感记录结果待确认"}
              </span>
              <button
                type="button"
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("farm:open-capture"));
                }}
                className="shrink-0 underline"
              >
                打开核对
              </button>
            </div>
          );
        }
        const origin = pendingOriginRoute(operation);
        return (
          <div
            key={operation.operationId}
            data-operation-id={operation.operationId}
            role="alert"
            className="farm-alert-error flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs"
          >
            <span>
              {operation.targetDate
                ? `原日期 ${operation.targetDate} 结果待确认`
                : "结果待确认"}
            </span>
            {origin && (
              <Link href={origin} className="shrink-0 underline">
                返回原入口核对
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}
