"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/lib/modal-focus";
import type { ResearchObject } from "@/lib/research-contract";

export function ObjectLinkDialog({
  open,
  objects,
  linked,
  writeEnabled,
  busy,
  error,
  onRetry,
  onClose,
  onLinkExisting,
  onCreate,
}: {
  open: boolean;
  objects: ResearchObject[];
  linked: string[];
  writeEnabled: boolean;
  busy: boolean;
  error?: string | null;
  onRetry?: () => void;
  onClose: () => void;
  onLinkExisting: (oid: string) => void;
  onCreate: (kind: "topic" | "question", label: string) => void;
}) {
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  const [kind, setKind] = useState<"topic" | "question">("question");
  const [label, setLabel] = useState("");
  useModalFocus(open, dialogRef, closeRef, close);

  useEffect(() => {
    if (!open) return;
    function onOtherModal(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      if (id && id !== "research-link") close();
    }
    window.addEventListener("farm:modal-open", onOtherModal);
    window.dispatchEvent(new CustomEvent("farm:modal-open", { detail: "research-link" }));
    return () => window.removeEventListener("farm:modal-open", onOtherModal);
  }, [close, open]);

  if (!open || !mounted) return null;
  const available = objects.filter((o) => !linked.includes(o.oid));
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] lg:items-center" role="dialog" aria-modal="true" aria-labelledby="research-link-title">
      <div ref={dialogRef} className="max-h-[calc(100dvh-1rem)] w-full max-w-[30rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 lg:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 id="research-link-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">关联主题或问题</h2>
          <button ref={closeRef} type="button" aria-label="关闭关联" onClick={close} className="flex size-11 items-center justify-center rounded-xl text-[var(--farm-muted)]">✕</button>
        </div>
        <p className="mt-1 text-xs text-[var(--farm-muted)]">仅建立关联，不订阅或启动调研；解除关联不删除材料、笔记或其他关联。</p>
        {error && (
          <p className="farm-alert-error mt-3 px-3 py-2 text-xs" role="alert">
            {error}
            {onRetry && <button type="button" onClick={onRetry} className="ml-2 underline">重新读取</button>}
          </p>
        )}
        {!error && objects.length === 0 && (
          <p className="mt-3 text-xs text-[var(--farm-muted)]">还没有已有主题或问题，可在下方新建并关联。</p>
        )}
        {available.length > 0 && (
          <div className="mt-3">
            <p className="text-xs font-semibold text-[var(--farm-ink)]">已有主题或问题</p>
            <ul className="mt-1 space-y-1">
              {available.map((obj) => (
                <li key={obj.oid} className="flex items-center justify-between gap-2 text-sm">
                  <span>{obj.kind === "question" ? "问题" : "主题"}：{obj.label}</span>
                  <button
                    type="button"
                    disabled={!writeEnabled || busy}
                    onClick={() => onLinkExisting(obj.oid)}
                    className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs disabled:opacity-50"
                  >
                    关联
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-4 border-t border-[var(--farm-line)] pt-3">
          <p className="text-xs font-semibold text-[var(--farm-ink)]">新建并关联</p>
          <div className="mt-2 flex gap-2">
            <select
              aria-label="关联类型"
              value={kind}
              onChange={(event) => setKind(event.target.value as "topic" | "question")}
              className="farm-input h-11 rounded-xl px-2 text-sm"
            >
              <option value="question">问题</option>
              <option value="topic">主题</option>
            </select>
            <input
              aria-label="关联名称"
              value={label}
              maxLength={120}
              placeholder="写下一个想追问的问题…"
              onChange={(event) => setLabel(event.target.value)}
              className="farm-input h-11 min-w-0 flex-1 rounded-xl px-3 text-sm"
            />
          </div>
          <button
            type="button"
            disabled={!writeEnabled || busy || !label.trim()}
            onClick={() => {
              onCreate(kind, label.trim());
              setLabel("");
            }}
            className="farm-primary-button mt-2 min-h-11 rounded-xl px-4 text-sm font-semibold disabled:opacity-50"
          >
            确认关联
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
