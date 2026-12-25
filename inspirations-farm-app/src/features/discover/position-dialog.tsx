"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useModalFocus } from "@/lib/modal-focus";

export function PositionDialog({
  open,
  sourceTitle,
  submitting,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  sourceTitle: string;
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (label: string) => void;
}) {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const [label, setLabel] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const close = useCallback(() => {
    if (!submitting) onCancel();
  }, [onCancel, submitting]);
  useModalFocus(open, dialogRef, closeRef, close);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      fieldRef.current?.focus();
    }, 0);
    function onOtherModal(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      if (id && id !== "discover-position") close();
    }
    window.addEventListener("farm:modal-open", onOtherModal);
    window.dispatchEvent(new CustomEvent("farm:modal-open", { detail: "discover-position" }));
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("farm:modal-open", onOtherModal);
    };
  }, [close, open]);

  if (!open || !mounted) return null;

  function submit() {
    const value = label.trim();
    if (!value) {
      setLocalError("请输入职位名称或原文编号");
      return;
    }
    if (value.length > 64) {
      setLocalError("职位名称最多 64 个字符");
      return;
    }
    if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(value)) {
      setLocalError("职位名称不能包含控制字符或换行");
      return;
    }
    setLocalError(null);
    onConfirm(value);
  }

  const dialog = (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] lg:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="discover-position-title"
    >
      <div
        ref={dialogRef}
        className="max-h-[calc(100dvh-1rem)] w-full max-w-[28rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 lg:rounded-2xl"
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        <div className="flex items-center justify-between">
          <h2 id="discover-position-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">
            确认独立职位
          </h2>
          <button
            ref={closeRef}
            type="button"
            aria-label="关闭确认职位"
            onClick={close}
            disabled={submitting}
            className="flex size-11 items-center justify-center rounded-xl text-[var(--farm-muted)] disabled:opacity-50"
          >
            ✕
          </button>
        </div>
        <p className="mt-1 text-xs text-[var(--farm-ink)]">{sourceTitle}</p>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          原公告中的职位名称或编号
          <Input
            ref={fieldRef}
            value={label}
            maxLength={64}
            disabled={submitting}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="例如：项目助理 A"
            className="farm-input mt-1 h-11 text-sm"
          />
        </label>
        <p className="mt-2 text-[11px] text-[var(--farm-muted)]">
          请先核对原文。本版确认后不能删除；确认只登记职位，不会写入笔记或提交申请。
        </p>
        {(localError || error) && (
          <p className="farm-alert-error mt-2 px-3 py-2 text-xs" role="alert">{localError ?? error}</p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" className="h-11 px-4" onClick={close} disabled={submitting}>
            取消
          </Button>
          <Button type="button" className="farm-primary-button h-11 px-4" onClick={submit} disabled={submitting}>
            {submitting ? "正在确认…" : "确认职位"}
          </Button>
        </div>
      </div>
    </div>
  );
  return createPortal(dialog, document.body);
}
