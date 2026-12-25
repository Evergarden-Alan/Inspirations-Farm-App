"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/lib/modal-focus";
import { toast } from "@/components/app-shell/toast";
import type { ReadingPreview } from "./preview";
import { levelLabel } from "./research-labels";

function previewText(preview: ReadingPreview): string {
  const lines = [
    `# ${preview.title}`,
    `版本：${preview.version} · 等级：${levelLabel(preview.level)}${preview.withdrawn ? " · 已撤回" : ""}`,
    "",
  ];
  for (const section of preview.sections) {
    lines.push(`## ${section.title}`);
    if (section.items.length === 0) lines.push(section.empty);
    for (const item of section.items) {
      const tag = item.status === "draft" ? "未保存草稿" : item.status === "saved" ? "已保存" : null;
      lines.push(`- ${tag ? `[${tag}] ` : ""}${item.text}`);
      for (const ref of item.refs) lines.push(`  （依据：${ref.locator}）`);
    }
    lines.push("");
  }
  if (preview.draft) lines.push("含未保存草稿（仅当前会话）");
  return lines.join("\n");
}

export function ReadingPreviewDialog({
  open,
  preview,
  onClose,
}: {
  open: boolean;
  preview: ReadingPreview | null;
  onClose: () => void;
}) {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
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
      if (id && id !== "research-preview") close();
    }
    window.addEventListener("farm:modal-open", onOtherModal);
    window.dispatchEvent(new CustomEvent("farm:modal-open", { detail: "research-preview" }));
    return () => window.removeEventListener("farm:modal-open", onOtherModal);
  }, [close, open]);

  if (!open || !mounted || !preview) return null;
  const text = previewText(preview);
  const dialog = (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] lg:items-center" role="dialog" aria-modal="true" aria-labelledby="research-preview-title">
      <div
        ref={dialogRef}
        className="max-h-[calc(100dvh-1rem)] w-full max-w-[38rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 lg:rounded-2xl"
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="research-preview-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">阅读笔记预览</h2>
          <button ref={closeRef} type="button" aria-label="关闭预览" onClick={close} className="flex size-11 items-center justify-center rounded-xl text-[var(--farm-muted)]">
            ✕
          </button>
        </div>
        <p className="mt-1 text-xs text-[var(--farm-muted)]">
          仅预览，不会写入 Obsidian、GitHub 或任何文件；来源事实、机器解释、个人理解与问题分区显示。已保存与未保存草稿分开标明。
        </p>
        <div className="mt-3 space-y-2 text-sm">
          <h3 className="farm-display text-base font-semibold text-[var(--farm-ink)]">{preview.title}</h3>
          <p className="text-xs text-[var(--farm-muted)]">
            版本 {preview.version} · {levelLabel(preview.level)}{preview.withdrawn ? " · 已撤回（来源内容隐藏）" : ""}{preview.draft ? " · 含未保存草稿" : ""}
          </p>
          {preview.sections.map((section) => (
            <section key={section.key} className="rounded-xl border border-[var(--farm-line)] p-3">
              <h4 className="text-xs font-semibold text-[var(--farm-ink)]">{section.title}</h4>
              {section.items.length === 0 ? (
                <p className="mt-1 text-xs text-[var(--farm-muted)]">{section.empty}</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {section.items.map((item, index) => (
                    <li key={index} className="whitespace-pre-wrap break-words text-xs text-[var(--farm-text)]">
                      {item.status && (
                        <span className="mr-1 rounded bg-[var(--farm-paper-deep)] px-1 py-0.5 text-[10px] text-[var(--farm-muted)]">
                          {item.status === "draft" ? `未保存草稿${item.step ? ` · 阶段 ${item.step}` : ""}` : item.step ? `已保存 · 阶段 ${item.step}` : "已保存"}
                        </span>
                      )}
                      {item.text}
                      {item.refs.length > 0 && (
                        <span className="block text-[11px] text-[var(--farm-muted)]">
                          依据：{item.refs.map((r) => r.locator).join("、")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
        <textarea
          ref={textRef}
          readOnly
          value={text}
          rows={6}
          aria-label="阅读笔记预览文本"
          className="farm-input mt-3 w-full rounded-xl p-2 font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="min-h-11 rounded-xl border border-[var(--farm-line)] px-4 text-sm"
            onClick={() => {
              textRef.current?.focus();
              textRef.current?.select();
            }}
          >
            全选文本
          </button>
          <button
            type="button"
            className="farm-primary-button min-h-11 rounded-xl px-4 text-sm font-semibold"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text);
                toast.success("已复制");
              } catch {
                toast.info("复制失败，请手动全选复制");
              }
            }}
          >
            复制文本
          </button>
        </div>
      </div>
    </div>
  );
  return createPortal(dialog, document.body);
}
