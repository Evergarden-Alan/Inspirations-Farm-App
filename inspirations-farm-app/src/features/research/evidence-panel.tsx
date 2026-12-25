"use client";

import type { ResearchDetail } from "@/lib/research-contract";

const LEVEL_LABEL: Record<string, string> = {
  citation: "仅题录",
  abstract: "可用摘要",
  full: "有全文依据",
};

export function EvidencePanel({ detail }: { detail: ResearchDetail }) {
  const payload = detail.current.payload;
  const card = detail.card;
  const guide = card?.guide;
  return (
    <section className="space-y-3 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4" aria-label="材料与证据">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-md bg-[var(--farm-green-soft)] px-2 py-0.5 font-semibold text-[var(--farm-green)]">
          {LEVEL_LABEL[detail.current.level] ?? detail.current.level}
        </span>
        <span className="text-[var(--farm-muted)]">版本：{detail.current.edition}</span>
      </div>
      {detail.current.status === "withdrawn" && (
        <p className="rounded-xl border border-[var(--farm-warning-line)] bg-[var(--farm-warning-bg)] px-3 py-2 text-xs text-[var(--farm-warning)]">
          该材料已撤回或展示权受限：来源内容与导读已隐藏，个人笔记与阅读记录仍保留。
        </p>
      )}
      {payload ? (
        <>
          <p className="text-sm text-[var(--farm-text)]">
            {payload.abstract ?? "仅取得题录，没有摘要。以下不生成虚构的研究结论。"}
          </p>
          <dl className="grid gap-1 text-xs text-[var(--farm-muted)] sm:grid-cols-2">
            <div>来源：{payload.source}</div>
            <div>类型：{payload.type} · 审阅：{payload.review}</div>
            <div>发表：{payload.published ?? "未知"}</div>
            <div>更新：{payload.updated ?? "未知"}</div>
          </dl>
          {payload.url && (
            <a
              href={payload.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block min-h-11 text-xs text-[var(--farm-green)] underline"
            >
              查看原站来源 ↗
            </a>
          )}
        </>
      ) : (
        <p className="text-sm text-[var(--farm-muted)]">当前版本正文不可展示。</p>
      )}
      {guide && guide.blocks.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-[var(--farm-ink)]">规则导读（机器解释，非本人观点）</h3>
          {guide.blocks.map((block, index) => (
            <p key={index} className="rounded-xl bg-[var(--farm-paper-deep)] px-3 py-2 text-sm text-[var(--farm-text)]">
              {block.text}
              {block.refs.length > 0 && (
                <span className="mt-1 block text-[11px] text-[var(--farm-muted)]">
                  依据：{block.refs.map((r) => `${r.locator}`).join("、")}
                </span>
              )}
            </p>
          ))}
        </div>
      )}
      {guide && guide.matches.length > 0 && (
        <p className="text-xs text-[var(--farm-muted)]">
          命中关注：{guide.matches.map((m) => m.label).join("、")} · 决定读法：{guide.modeReason}
        </p>
      )}
      {!guide && (
        <p className="text-xs text-[var(--farm-muted)]">本期没有推荐理由；不捏造推荐依据。</p>
      )}
    </section>
  );
}
