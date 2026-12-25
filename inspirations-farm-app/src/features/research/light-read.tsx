"use client";

import type { ResearchDetail } from "@/lib/research-contract";

export function LightRead({
  detail,
  reading,
  writeEnabled,
  busy,
  onMode,
  onLightDone,
  onPreview,
}: {
  detail: ResearchDetail;
  reading: ResearchDetail["reading"];
  writeEnabled: boolean;
  busy: boolean;
  onMode: (mode: "deep" | "light" | null) => void;
  onLightDone: (value: boolean) => void;
  onPreview: () => void;
}) {
  const payload = detail.current.payload;
  const isNews = payload?.type === "news";
  if (isNews) {
    return (
      <section className="space-y-3 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
        <p className="farm-kicker">机构资讯</p>
        <h2 className="farm-display text-xl font-semibold text-[var(--farm-ink)]">{payload?.title}</h2>
        <p className="text-sm text-[var(--farm-text)]">来自机构的消息，并非研究证据。可收藏、稍后读或关联问题。</p>
      </section>
    );
  }
  return (
    <section className="space-y-3 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
      <p className="farm-kicker">视野轻读 / 约 30 秒</p>
      <h2 className="farm-display text-xl font-semibold text-[var(--farm-ink)]">
        {payload?.title ?? "材料不可展示"}
      </h2>
      <p className="text-sm leading-7 text-[var(--farm-text)]">
        {payload?.abstract ?? "仅取得题录：可以收藏或稍后读，系统不会补写摘要或结论。"}
      </p>
      <div className="rounded-xl bg-[var(--farm-green-soft)] px-4 py-3 text-sm text-[var(--farm-text)]">
        <p className="font-semibold">换个角度想</p>
        <p className="mt-1">轻读只回答“发生了什么、为何可能相关、不能推出什么”。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!writeEnabled || busy}
          aria-pressed={reading.lightDone}
          onClick={() => onLightDone(!reading.lightDone)}
          className="farm-primary-button min-h-11 rounded-xl px-4 text-sm font-semibold disabled:opacity-50"
        >
          {reading.lightDone ? "轻读已结束 ✓" : "看到这里就好 ✓"}
        </button>
        <button
          type="button"
          disabled={!writeEnabled || busy}
          onClick={() => onMode("deep")}
          className="min-h-11 rounded-xl border border-[var(--farm-line)] px-4 text-sm text-[var(--farm-ink)] disabled:opacity-50"
        >
          {reading.stage > 0 ? "回到精读书签 →" : "转为精读 →"}
        </button>
        <button type="button" className="min-h-11 px-3 text-sm text-[var(--farm-green)] underline" onClick={onPreview}>
          阅读笔记预览
        </button>
      </div>
      <p className="text-xs text-[var(--farm-muted)]">不需要写笔记，轻读结束不会标记读完原文。</p>
    </section>
  );
}
