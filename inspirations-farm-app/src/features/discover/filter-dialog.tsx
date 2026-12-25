"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useModalFocus } from "@/lib/modal-focus";
import { EMPTY_QUERY, type FeedQueryState } from "./use-feed";

const INTENTS = [
  { value: "", label: "不限意图" },
  { value: "none", label: "未标记" },
  { value: "interested", label: "感兴趣" },
  { value: "investigate", label: "需要进一步调查" },
  { value: "intend_apply", label: "有意申请" },
  { value: "not_now", label: "暂不考虑" },
];

const DUES = [
  { value: "", label: "全部截止类型" },
  { value: "week", label: "七日内" },
  { value: "future", label: "其他未来日期" },
  { value: "filled", label: "招满即止" },
  { value: "long", label: "长期有效" },
  { value: "unknown", label: "日期待核验" },
  { value: "past", label: "已截止" },
];

export type FilterDraft = FeedQueryState;

export function FilterDialog({
  open,
  draft,
  onChange,
  onCancel,
  onReset,
  onApply,
}: {
  open: boolean;
  draft: FilterDraft;
  onChange: (next: FilterDraft) => void;
  onCancel: () => void;
  onReset: () => void;
  onApply: () => void;
}) {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => onCancel(), [onCancel]);
  useModalFocus(open, dialogRef, closeRef, close);

  useEffect(() => {
    if (!open) return;
    function onOtherModal(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      if (id && id !== "discover-filter") close();
    }
    window.addEventListener("farm:modal-open", onOtherModal);
    window.dispatchEvent(new CustomEvent("farm:modal-open", { detail: "discover-filter" }));
    return () => window.removeEventListener("farm:modal-open", onOtherModal);
  }, [close, open]);

  if (!open || !mounted) return null;
  const dialog = (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] lg:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="discover-filter-title"
    >
      <div
        ref={dialogRef}
        className="max-h-[calc(100dvh-1rem)] w-full max-w-[28rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 lg:rounded-2xl"
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        <div className="flex items-center justify-between">
          <h2 id="discover-filter-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">筛选公告</h2>
          <button
            ref={closeRef}
            type="button"
            onClick={close}
            aria-label="关闭筛选"
            className="flex size-11 items-center justify-center rounded-xl text-[var(--farm-muted)]"
          >
            ✕
          </button>
        </div>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          关键词
          <Input
            value={draft.q}
            maxLength={64}
            onChange={(event) => onChange({ ...draft, q: event.target.value })}
            className="farm-input mt-1 h-11"
          />
        </label>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          城市
          <Input
            value={draft.city}
            maxLength={40}
            disabled={draft.unknownCity}
            onChange={(event) => onChange({ ...draft, city: event.target.value })}
            className="farm-input mt-1 h-11"
          />
        </label>
        <label className="mt-2 flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={draft.unknownCity}
            onChange={(event) =>
              onChange({ ...draft, unknownCity: event.target.checked, city: event.target.checked ? "" : draft.city })
            }
          />
          城市待核验
        </label>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          我的意图
          <select
            value={draft.intent ?? ""}
            onChange={(event) => onChange({ ...draft, intent: event.target.value || null })}
            className="farm-input mt-1 h-11 w-full"
          >
            {INTENTS.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </select>
        </label>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          截止类型
          <select
            value={draft.due ?? ""}
            onChange={(event) => onChange({ ...draft, due: event.target.value || null })}
            className="farm-input mt-1 h-11 w-full"
          >
            {DUES.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </select>
        </label>
        {draft.view !== "brief" && (
          <label className="mt-3 block text-xs text-[var(--farm-muted)]">
            排序
            <select
              value={draft.sort}
              onChange={(event) => onChange({ ...draft, sort: event.target.value as "recent" | "deadline" })}
              className="farm-input mt-1 h-11 w-full"
            >
              <option value="recent">最近更新</option>
              <option value="deadline">截止优先</option>
            </select>
          </label>
        )}
        <p className="mt-3 text-[11px] text-[var(--farm-muted)]">
          七日内包含今天和之后六天，按北京时间计算。方向可对标题、机构与当前要求做关键词查找。
        </p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <Button type="button" variant="outline" className="h-11 px-4" onClick={onReset}>清空条件</Button>
          <Button type="button" className="farm-primary-button h-11 px-4" onClick={onApply}>应用筛选</Button>
        </div>
      </div>
    </div>
  );
  return createPortal(dialog, document.body);
}

export function emptyDraft(view: FeedQueryState["view"]): FilterDraft {
  return { ...EMPTY_QUERY, view, group: null };
}
