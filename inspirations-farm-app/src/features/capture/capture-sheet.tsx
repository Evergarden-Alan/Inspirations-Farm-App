"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PriorityPicker } from "@/components/priority-picker";
import { PendingOperationNotice } from "@/components/pending-operation-notice";
import { useLogicalDay } from "@/components/app-shell/logical-day-provider";
import { useTextCapture } from "@/features/capture/use-text-capture";

export function CaptureSheet() {
  const {
    open,
    draft,
    submitting,
    verifyingId,
    error,
    readFailed,
    refreshFailed,
    confirmDiscard,
    activeOperation,
    myPending,
    otherSurfaceLock,
    requestClose,
    cancelDiscard,
    discardAndClose,
    setDestination,
    setRaw,
    setPriority,
    setTags,
    submit,
    verify,
    retryRead,
    copyDraft,
  } = useTextCapture();
  const sheetRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const locked = submitting || verifyingId !== null || Boolean(activeOperation) || Boolean(myPending);
  const otherLocked = Boolean(otherSurfaceLock);
  const isInspiration = draft.destination === "inspiration";
  const pendingRecord = myPending ?? null;
  const { viewDate, switchToDate } = useLogicalDay();

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => fieldRef.current?.focus(), 0);
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, requestClose]);

  function handleSubmitKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="capture-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-40 bg-[var(--farm-overlay)] backdrop-blur-[2px]"
            onClick={requestClose}
          />
          <motion.div
            key="capture-sheet"
            ref={sheetRef}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 30 }}
            className="farm-capture-sheet fixed inset-x-0 bottom-0 z-50 mx-auto rounded-t-[2rem] border-t border-[var(--farm-line)] bg-[var(--farm-paper)] p-4 shadow-2xl lg:inset-auto lg:right-6 lg:top-[5.25rem] lg:w-[26rem] lg:rounded-2xl lg:border"
            style={{
              paddingBottom: "calc(1rem + env(safe-area-inset-bottom))",
              maxHeight: "calc(100dvh - 1.5rem)",
              overflowY: "auto",
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="capture-sheet-title"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="farm-kicker mb-0.5">QUICK CAPTURE</p>
                <h2
                  id="capture-sheet-title"
                  className="farm-display text-xl font-semibold text-[var(--farm-ink)]"
                >
                  记一笔
                </h2>
              </div>
              <button
                type="button"
                onClick={requestClose}
                aria-label="关闭"
                className="flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-xl text-[var(--farm-muted)] transition-colors hover:bg-[var(--farm-paper-deep)]"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-3 flex items-center gap-1 rounded-2xl bg-[var(--farm-paper-deep)] p-1" role="group" aria-label="保存位置">
              <button
                type="button"
                aria-pressed={draft.destination === "note"}
                onClick={() => setDestination("note")}
                disabled={locked}
                className="min-h-10 flex-1 rounded-xl px-2 text-sm font-medium text-[var(--farm-ink)] aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
              >
                杂记
              </button>
              <button
                type="button"
                aria-pressed={draft.destination === "inspiration"}
                onClick={() => setDestination("inspiration")}
                disabled={locked}
                className="min-h-10 flex-1 rounded-xl px-2 text-sm font-medium text-[var(--farm-ink)] aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
              >
                灵感
              </button>
            </div>

            <p className="mt-2 text-xs text-[var(--farm-muted)]">
              {isInspiration
                ? "独立灵感 · 不加入日程"
                : draft.targetDate !== viewDate
                  ? `${draft.targetDate} · 原日记录（当前查看 ${viewDate}）`
                  : `${draft.targetDate} · 今日杂记`}
              {draft.destination === "note" && otherSurfaceLock
                ? ` · ${draft.targetDate} 已有一条杂记待核对`
                : ""}
            </p>
            {draft.destination === "note" && draft.targetDate !== viewDate && (
              <button
                type="button"
                onClick={() => switchToDate(draft.targetDate)}
                className="mt-1 text-xs text-[var(--farm-green)] underline"
              >
                返回 {draft.targetDate} 核对
              </button>
            )}

            <label className="mt-3 block text-xs text-[var(--farm-muted)]" htmlFor="capture-sheet-field">
              记录内容
            </label>
            <Textarea
              id="capture-sheet-field"
              ref={fieldRef}
              aria-label="记录内容"
              placeholder={isInspiration ? "写下此刻的想法…" : "记一笔杂记…"}
              rows={4}
              value={draft.raw}
              onChange={(event) => setRaw(event.target.value)}
              onKeyDown={handleSubmitKeyDown}
              disabled={locked}
              maxLength={10000}
              className="farm-input mt-1.5 min-h-[104px] resize-none rounded-2xl text-base leading-relaxed"
            />

            {isInspiration && (
              <div className="mt-3 space-y-3">
                <PriorityPicker
                  value={draft.priority}
                  onChange={setPriority}
                  disabled={locked}
                />
                <label className="block text-xs text-[var(--farm-muted)]" htmlFor="capture-sheet-tags">
                  标签
                </label>
                <Input
                  id="capture-sheet-tags"
                  placeholder="标签, 逗号分隔"
                  value={draft.tags}
                  onChange={(event) => setTags(event.target.value)}
                  disabled={locked}
                  className="farm-input h-10 text-sm"
                />
              </div>
            )}

            {pendingRecord && (
              <div className="mt-3">
                <PendingOperationNotice
                  operation={pendingRecord}
                  disabled={verifyingId !== null || submitting}
                  onVerify={(record) => void verify(record)}
                />
              </div>
            )}

            {activeOperation && !pendingRecord && (
              <p className="farm-alert-error mt-3 px-3 py-2 text-xs" role="status">
                {activeOperation.kind === "addNote"
                  ? `正在保存到 ${activeOperation.targetDate}…`
                  : "正在种下灵感…"}
              </p>
            )}

            {error && (
              <div
                className="farm-alert-error mt-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                role="alert"
              >
                <span>{error}</span>
                {(readFailed || refreshFailed) && (
                  <button
                    type="button"
                    onClick={() => void retryRead()}
                    disabled={submitting || verifyingId !== null}
                    className="shrink-0 underline disabled:opacity-50"
                  >
                    {refreshFailed ? "重新读取" : "重试读取"}
                  </button>
                )}
              </div>
            )}

            {(error || locked) && draft.raw.trim() && (
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[var(--farm-muted)]">
                <button
                  type="button"
                  onClick={() => void copyDraft()}
                  className="underline"
                >
                  复制文字
                </button>
              </div>
            )}

            <div className="mt-4 flex items-center justify-between gap-3">
              <span className="text-[11px] text-[var(--farm-muted)]">
                {isInspiration ? "Ctrl/⌘+Enter 保存" : "Ctrl/⌘+Enter 保存 · Enter 换行"}
              </span>
              <Button
                type="button"
                onClick={() => void submit()}
                disabled={
                  locked ||
                  otherLocked ||
                  !draft.raw.trim() ||
                  (draft.destination === "note" && readFailed)
                }
                className="farm-primary-button h-11 px-5"
              >
                {submitting ? "保存中..." : isInspiration ? "种下灵感" : "保存"}
              </Button>
            </div>

            {confirmDiscard && (
              <div
                className="farm-alert-error mt-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                role="alert"
              >
                <span>放弃未保存的文字？</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={cancelDiscard}
                    className="min-h-9 rounded-lg px-2 underline"
                  >
                    继续编辑
                  </button>
                  <button
                    type="button"
                    onClick={discardAndClose}
                    className="min-h-9 rounded-lg bg-[var(--farm-danger)] px-3 font-semibold text-[var(--farm-paper-raised)]"
                  >
                    放弃
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
