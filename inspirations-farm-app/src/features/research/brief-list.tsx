"use client";

import type { ResearchPage, ResearchPageItem } from "@/lib/research-contract";
import type { ResearchViewId } from "./query";

const TABS: Array<{ id: ResearchViewId; label: string }> = [
  { id: "brief", label: "简报" },
  { id: "active", label: "精读中" },
  { id: "later", label: "稍后读" },
  { id: "saved", label: "收藏" },
  { id: "linked", label: "已关联" },
];

const MODE_LABEL: Record<string, string> = { deep: "研究精读", light: "视野轻读", news: "机构资讯" };
const REASON_LABEL: Record<string, string> = { direct: "命中关注", bridge: "方法关联", explore: "视野拓展" };

export function BriefList({
  page,
  view,
  status,
  error,
  stale,
  refreshing,
  writeEnabled,
  busyTarget,
  onView,
  onOpen,
  onLoadMore,
  onRetry,
  onToggleFlag,
  onDone,
}: {
  page: ResearchPage | null;
  view: ResearchViewId;
  status: string;
  error: string | null;
  stale: boolean;
  refreshing: boolean;
  writeEnabled: boolean;
  busyTarget: string | null;
  onView: (view: ResearchViewId) => void;
  onOpen: (item: { wid: string; vid: string }) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onToggleFlag: (item: ResearchPageItem, key: "saved" | "later") => void;
  onDone: (item: ResearchPageItem) => void;
}) {
  const latest = page?.latest ?? null;
  const issue = page?.issue ?? null;
  const lastUsable = page?.lastUsable ?? null;
  return (
    <div className="space-y-3">
      <section className="farm-research-hero relative overflow-hidden rounded-[1.4rem] border border-[var(--farm-line)] bg-[var(--farm-green-soft)] px-5 py-5 sm:px-8">
        <p className="farm-kicker">探索 / 科研 {issue?.day ? `· ${issue.day}` : ""}</p>
        <h1 className="farm-display mt-1 text-2xl font-semibold text-[var(--farm-ink)] sm:text-3xl">林间科研简报</h1>
        <p className="mt-1 max-w-xl text-sm text-[var(--farm-text)]">把时间留给重要的问题，也给好奇心留一扇窗。</p>
      </section>

      {latest && (
        <div
          role="status"
          className={`rounded-2xl border px-4 py-3 text-sm ${
            latest.status === "failed"
              ? "border-[var(--farm-warning-line)] bg-[var(--farm-warning-bg)] text-[var(--farm-warning)]"
              : latest.status === "partial"
                ? "border-[var(--farm-info-line)] bg-[var(--farm-info-bg)] text-[var(--farm-info)]"
                : "border-[var(--farm-line)] bg-[var(--farm-paper)] text-[var(--farm-text)]"
          }`}
        >
          {latest.status === "failed" ? (
            <p>
              今日未能获取新简报
              {issue && issue.day !== latest.day ? ` · 这里保留的是 ${issue.day} 日的上一期` : ""}
              {lastUsable ? ` · 上次可用期 ${lastUsable.day}` : " · 暂无历史可用期"}
            </p>
          ) : latest.status === "partial" ? (
            <p>
              部分来源未完成（{latest.sources.filter((s) => s.status === "ok").length} / {latest.sources.length} 个来源完成）
              · 以下是已取得的材料，不代表全部。
            </p>
          ) : (
            <p>
              {latest.sources.length} 个来源完成 · {latest.sources.map((s) => `${s.source} ${s.status === "ok" ? "完成" : s.status}`).join(" ")}
            </p>
          )}
          <p className="mt-1 text-xs opacity-80">
            {page?.items.length ?? 0} 条 · 检查日 {latest.day}
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="科研视图">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={view === tab.id}
              onClick={() => onView(tab.id)}
              className="min-h-11 rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper)] px-3 text-sm text-[var(--farm-ink)] aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)]"
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="farm-alert-error flex flex-wrap items-center gap-2 px-3 py-2 text-xs" role="alert">
          {error}
          <button type="button" className="underline" onClick={onRetry}>重新读取</button>
        </div>
      )}
      {stale && <p className="text-xs text-[var(--farm-muted)]">当前显示上次成功读取的内容，只读；恢复后请重新读取。</p>}
      {status === "loading" && <p className="py-6 text-center text-sm text-[var(--farm-muted)]">正在读取…</p>}
      {status === "failed" && !page && (
        <div className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-6 text-center text-sm text-[var(--farm-muted)]">
          暂时无法读取科研材料，不会触发新一轮检索。
          <button type="button" className="ml-2 underline" onClick={onRetry}>重新读取</button>
        </div>
      )}
      {page && page.items.length === 0 && status === "ready" && (
        <div className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-6 text-center text-sm text-[var(--farm-muted)]">
          {view === "brief"
            ? "今日没有符合条件的材料，收藏仍可查看。"
            : view === "active"
              ? "精读可以随时停下，下次从原来的位置继续。"
              : "这里暂时没有材料。"}
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-3">
          {page?.items.map((item) => {
            const withdrawn = item.status === "withdrawn";
            const busy = busyTarget === item.wid;
            return (
              <article
                key={`${item.wid}:${item.vid}`}
                className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4"
                data-research-item={`${item.wid}:${item.vid}`}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-md bg-[var(--farm-green-soft)] px-2 py-0.5 font-semibold text-[var(--farm-green)]">
                    {MODE_LABEL[item.mode] ?? item.mode}
                  </span>
                  {item.reason && (
                    <span className="rounded-md bg-[var(--farm-paper-deep)] px-2 py-0.5 text-[var(--farm-text)]">
                      {REASON_LABEL[item.reason] ?? item.reason}
                    </span>
                  )}
                  <span className="text-[var(--farm-muted)]">
                    {item.type} · {item.level}
                  </span>
                  {withdrawn && (
                    <span className="rounded-md bg-[var(--farm-warning-bg)] px-2 py-0.5 text-[var(--farm-warning)]">已撤回或不可展示</span>
                  )}
                </div>
                <h2 className="farm-display mt-2 text-lg font-semibold text-[var(--farm-ink)]">
                  <button
                    type="button"
                    className="min-h-11 text-left underline-offset-4 hover:underline focus-visible:underline"
                    onClick={() => onOpen({ wid: item.wid, vid: item.vid })}
                  >
                    {item.title || (withdrawn ? "材料已撤回" : "（无标题）")}
                  </button>
                </h2>
                {item.why && item.why.blocks.length > 0 && (
                  <p className="mt-1 text-sm text-[var(--farm-text)]">
                    {item.why.blocks[0].text}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {item.why && item.why.matches.length > 0 && (
                    <span className="text-xs text-[var(--farm-muted)]">
                      命中：{item.why.matches.map((m) => m.label).join("、")}
                    </span>
                  )}
                  <span className="flex-1" />
                  <button
                    type="button"
                    aria-pressed={item.saved}
                    aria-label={`${item.saved ? "取消收藏" : "收藏"}「${item.title || "材料"}」`}
                    disabled={!writeEnabled || busy || withdrawn}
                    onClick={() => onToggleFlag(item, "saved")}
                    className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
                  >
                    {item.saved ? "已收藏" : "收藏"}
                  </button>
                  <button
                    type="button"
                    aria-pressed={item.later}
                    aria-label={`${item.later ? "移出稍后读" : "稍后读"}「${item.title || "材料"}」`}
                    disabled={!writeEnabled || busy || withdrawn}
                    onClick={() => onToggleFlag(item, "later")}
                    className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
                  >
                    {item.later ? "已稍后读" : "稍后读"}
                  </button>
                  <button
                    type="button"
                    className="farm-primary-button min-h-11 rounded-xl px-4 text-xs font-semibold"
                    onClick={() => onOpen({ wid: item.wid, vid: item.vid })}
                  >
                    {item.mode === "deep"
                      ? item.finished ? "回顾精读" : item.stage > 0 ? "继续精读" : "开始精读"
                      : item.mode === "news" ? "看消息" : "轻读一下"}
                  </button>
                </div>
                {item.mode === "light" && !withdrawn && item.reason && (
                  <button
                    type="button"
                    className="mt-2 min-h-9 text-xs text-[var(--farm-green)] underline"
                    disabled={!writeEnabled || busy}
                    onClick={() => onDone(item)}
                  >
                    轻读已看完（不标记全文已读）
                  </button>
                )}
              </article>
            );
          })}
          {page?.next && (
            <button
              type="button"
              onClick={onLoadMore}
              disabled={refreshing}
              className="min-h-11 w-full rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper)] text-sm text-[var(--farm-ink)] disabled:opacity-50"
            >
              {refreshing ? "加载中…" : "加载更多"}
            </button>
          )}
        </div>
        <aside className="space-y-3">
          <section className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
            <h2 className="farm-display text-base font-semibold text-[var(--farm-ink)]">精读书签</h2>
            <p className="mt-1 text-xs text-[var(--farm-muted)]">
              精读可以随时停下，下次从原来的位置继续。
            </p>
            <button
              type="button"
              className="mt-2 min-h-11 text-sm text-[var(--farm-green)] underline"
              onClick={() => onView("active")}
            >
              查看精读中 →
            </button>
          </section>
          <section className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
            <h2 className="farm-display text-base font-semibold text-[var(--farm-ink)]">我的关注</h2>
            <p className="mt-1 text-xs text-[var(--farm-muted)]">
              优先级决定多常看到，读法决定打开后怎么读。单篇切换不会改变整个方向的读法。
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
