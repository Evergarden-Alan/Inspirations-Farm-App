"use client";

import type { OperationIntent } from "@/lib/pending-operation-registry";

export function PendingOperationNotice({
  operation,
  disabled = false,
  onVerify,
}: {
  operation: OperationIntent;
  disabled?: boolean;
  onVerify: (operation: OperationIntent) => void;
}) {
  const message = operation.targetDate
    ? `原日期 ${operation.targetDate} 结果待确认，请先核对结果后再操作`
    : "结果待确认，请先核对结果后再操作";
  return (
    <div
      data-operation-id={operation.operationId}
      role="alert"
      className="farm-alert-error flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs"
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={() => onVerify(operation)}
        disabled={disabled}
        className="shrink-0 underline disabled:opacity-50"
      >
        核对结果
      </button>
    </div>
  );
}
