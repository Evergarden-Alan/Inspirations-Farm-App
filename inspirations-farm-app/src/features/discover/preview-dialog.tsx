"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { useModalFocus } from "@/lib/modal-focus";
import { toast } from "@/components/app-shell/toast";

export function PreviewDialog({
  open,
  noteText,
  title,
  positionLabel,
  sourceTitle,
  onClose,
}: {
  open: boolean;
  noteText: string;
  title: string;
  positionLabel: string;
  sourceTitle: string;
  onClose: () => void;
}) {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  useModalFocus(open, dialogRef, closeRef, close);

  useEffect(() => {
    if (!open) return;
    function onOtherModal(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      if (id && id !== "discover-preview") close();
    }
    window.addEventListener("farm:modal-open", onOtherModal);
    window.dispatchEvent(new CustomEvent("farm:modal-open", { detail: "discover-preview" }));
    return () => window.removeEventListener("farm:modal-open", onOtherModal);
  }, [close, open]);

  if (!open || !mounted) return null;
  const dialog = (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] lg:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="discover-preview-title"
    >
      <div
        ref={dialogRef}
        className="max-h-[calc(100dvh-1rem)] w-full max-w-[34rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 lg:rounded-2xl"
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="discover-preview-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">
            {title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            aria-label="关闭预览"
            onClick={close}
            className="flex size-11 shrink-0 items-center justify-center rounded-xl text-[var(--farm-muted)]"
          >
            ✕
          </button>
        </div>
        <p className="mt-1 text-xs text-[var(--farm-muted)]">
          仅预览文本，不会自动创建或覆盖文件，也不代表已投递。请在 Obsidian 中核对是否已有同一职位的笔记。
        </p>
        <dl className="mt-2 space-y-1 text-xs text-[var(--farm-ink)]">
          <div><dt className="inline text-[var(--farm-muted)]">职位：</dt><dd className="inline">{positionLabel}</dd></div>
          <div><dt className="inline text-[var(--farm-muted)]">来源公告：</dt><dd className="inline">{sourceTitle}</dd></div>
        </dl>
        <textarea
          ref={textRef}
          readOnly
          value={noteText}
          rows={14}
          className="farm-input mt-2 w-full font-mono text-xs"
          aria-label="申请笔记内容"
          onFocus={(event) => event.currentTarget.select()}
        />
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11 px-4"
            onClick={() => {
              const node = textRef.current;
              node?.focus();
              node?.select();
            }}
          >
            全选文本
          </Button>
          <Button
            type="button"
            className="farm-primary-button h-11 px-4"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(noteText);
                toast.success("已复制");
              } catch {
                toast.info("复制失败，请手动全选复制");
              }
            }}
          >
            复制文本
          </Button>
        </div>
      </div>
    </div>
  );
  return createPortal(dialog, document.body);
}
