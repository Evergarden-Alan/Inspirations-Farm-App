"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { summary, sourceLink, previewNote } from "@/features/discover/model";
import {
  EMPTY_QUERY,
  applyQueryPatch,
  checkFeedReceipt,
  feedCommandPath,
  postFeedCommand,
  useFeed,
  useFeedDetail,
  type FeedAction,
  type FeedQueryState,
} from "@/features/discover/use-feed";
import type { FeedDetail, FeedPage } from "@/lib/feed-contract";
import { toast } from "@/components/app-shell/toast";
import { FilterDialog, emptyDraft } from "@/features/discover/filter-dialog";
import { PreviewDialog } from "@/features/discover/preview-dialog";
import { PositionDialog } from "@/features/discover/position-dialog";
import { useFeedPending, useFeedPendingRegistry } from "@/features/discover/feed-pending-provider";

const GROUPS: Array<{ id: "due" | "changed" | "fresh" | "later"; label: string }> = [
  { id: "due", label: "即将截止" },
  { id: "changed", label: "关注变更" },
  { id: "fresh", label: "今日发现" },
  { id: "later", label: "待读" },
];

const VIEWS: Array<{ id: FeedQueryState["view"]; label: string }> = [
  { id: "brief", label: "简报" },
  { id: "all", label: "全部" },
  { id: "today", label: "今日日报" },
  { id: "saved", label: "收藏" },
  { id: "later", label: "稍后读" },
];

const INTENTS = [
  { value: "none", label: "未标记" },
  { value: "interested", label: "感兴趣" },
  { value: "investigate", label: "需要进一步调查" },
  { value: "intend_apply", label: "有意申请" },
  { value: "not_now", label: "暂不考虑" },
] as const;

type IntentValue = (typeof INTENTS)[number]["value"];

function deadlineLabel(detail: Pick<FeedDetail, "deadlineKind" | "deadlineDate"> | FeedPage["items"][number]): string {
  if (detail.deadlineKind === "long_term") return "长期有效";
  if (detail.deadlineKind === "until_filled") return "招满即止";
  if (detail.deadlineKind === "unknown") return "日期待核验";
  return detail.deadlineDate ?? "日期待核验";
}

function readStateLabel(state: "unread" | "read" | "later"): string {
  if (state === "later") return "稍后读";
  if (state === "read") return "已读";
  return "未读";
}

export function DiscoverView({ feedEnabled, writeEnabled }: { feedEnabled: boolean; writeEnabled: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const selectedId = searchParams.get("item");
  const feed = useFeed(feedEnabled);
  const currentQueryRef = useRef<FeedQueryState>(feed.query);
  useEffect(() => {
    currentQueryRef.current = feed.query;
  }, [feed.query]);
  const detailState = useFeedDetail(feedEnabled, selectedId, feed.page?.snapshot ?? null);
  const pending = useFeedPending();
  const registry = useFeedPendingRegistry();
  const [filterOpen, setFilterOpen] = useState(false);
  const [draft, setDraft] = useState<FeedQueryState>(EMPTY_QUERY);
  const [note, setNote] = useState<{ text: string; label: string } | null>(null);
  const [positionOpen, setPositionOpen] = useState(false);
  const [positionError, setPositionError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const autoSelectedRef = useRef(false);
  const lastListSnapshotRef = useRef<string | null>(null);
  const lastDetailIdRef = useRef<string | null>(null);
  const detail = detailState.detail;
  const busy = pending !== null || verifying;

  useEffect(() => {
    if (!feedEnabled) return;
    if (feed.page) lastListSnapshotRef.current = feed.page.snapshot;
  }, [feed.page, feedEnabled]);

  useEffect(() => {
    if (!feedEnabled) return;
    if (selectedId) {
      lastDetailIdRef.current = selectedId;
      return;
    }
    if (autoSelectedRef.current) return;
    if (!feed.page?.items.length) return;
    if (!window.matchMedia("(min-width: 801px)").matches) return;
    autoSelectedRef.current = true;
    lastDetailIdRef.current = feed.page.items[0].itemId;
    router.replace(`${pathname}?item=${encodeURIComponent(feed.page.items[0].itemId)}`, { scroll: false });
  }, [feed.page, feedEnabled, pathname, router, selectedId]);

  const handleVerified = useCallback(
    (itemId: string) => {
      registry.clear(pending?.operationId ?? "");
      const stillValid = detail && detail.itemId === itemId && lastListSnapshotRef.current;
      const oldPage = feed.page;
      if (stillValid) detailState.refresh();
      feed.reload();
      setNotice(null);
      if (stillValid) {
        const detailSnapshot = (detail as FeedDetail & { snapshot?: string }).snapshot;
        if (detailSnapshot && oldPage && detailSnapshot !== oldPage.snapshot) {
          setNotice("变更已确认，列表已刷新");
        }
      }
    },
    [detail, detailState, feed, pending, registry]
  );

  async function verifyPending() {
    if (!pending || verifying) return;
    setVerifying(true);
    const result = await checkFeedReceipt(pending.itemId, pending.operationId);
    setVerifying(false);
    if (!result.ok) {
      toast.info("结果仍未确认，请稍后再核对");
      return;
    }
    toast.success("变更已确认");
    handleVerified(pending.itemId);
  }

  async function submitCommand(item: Pick<FeedDetail, "itemId" | "userRevision" | "sourceRevision">, action: FeedAction, value: unknown) {
    if (!writeEnabled || busy) return;
    const record = registry.reserve({
      itemId: item.itemId,
      action,
      value,
      baseRevision: item.userRevision,
      sourceRevision: item.sourceRevision,
    });
    if (!record) return;
    try {
      const result = await postFeedCommand(
        feedCommandPath(item.itemId, action),
        {
          operationId: record.operationId,
          baseRevision: item.userRevision,
          sourceRevision: item.sourceRevision,
          action,
          value,
        },
        {
          request: (u, init) => fetch(u, { ...init, credentials: "same-origin" }),
          signal: new AbortController().signal,
          budgetMs: 3000,
        }
      );
      if (result.status === 200) {
        registry.clear(record.operationId);
        if (action === "intent" && value === "not_now") {
          if (currentQueryRef.current.view === "brief") {
            const next = applyQueryPatch(currentQueryRef.current, { view: "all", intent: "not_now", group: null });
            feed.setQuery(next);
          }
          toast.info("已移出简报，可在全部中恢复");
        } else if (action === "save" && value === true) {
          toast.success("已收藏");
        } else if (action === "position") {
          toast.success("已确认职位，尚未创建笔记");
        } else {
          toast.success("已保存");
        }
        const removedLastSaved = action === "save" && value === false && currentQueryRef.current.view === "saved" && feed.page?.matched === 1;
        if (removedLastSaved) {
          setNotice("已取消收藏并移出当前列表，可在全部中找回");
          detailState.clear();
          lastDetailIdRef.current = null;
          autoSelectedRef.current = true;
          router.replace(pathname, { scroll: false });
        }
        if (!removedLastSaved) detailState.refresh();
        feed.reload();
        return;
      }
      registry.release(record.operationId);
      const code = result.code ?? "CONFLICT";
      if (code === "REVISION_CONFLICT") {
        toast.info("内容已更新，请重新确认后再操作");
        detailState.refresh();
        feed.reload();
      } else if (code === "POSITION_EXISTS") {
        setPositionError("该职位已确认过，请核对已有职位");
        setPositionOpen(true);
      } else if (code === "POSITION_LIMIT") {
        setPositionError("每份公告最多确认 12 个职位");
        setPositionOpen(true);
      } else if (code === "OPERATION_CONFLICT") {
        toast.error("操作编号冲突，请重试");
      } else if (code === "NOT_FOUND") {
        toast.info("该公告已不存在，请重新读取");
        feed.reload();
      } else {
        toast.info("操作未接受");
      }
    } catch {
      registry.markPending(record.operationId);
      toast.info("结果待确认，请核对原操作；不会自动重试");
    }
  }

  if (!feedEnabled) {
    return (
      <Card className="farm-panel">
        <CardContent className="p-6 text-sm text-[var(--farm-muted)]">
          探索功能尚未启用。
        </CardContent>
      </Card>
    );
  }

  const page = feed.page;
  const day = page?.asOfDay ?? "";
  const headline = page
    ? summary(
        day,
        page.latest
          ? {
              reportDay: page.latest.reportDay,
              status: page.latest.status,
              delivery: page.latest.delivery,
              reported: page.latest.reported,
            }
          : null,
        page.todayMentions
      )
    : feed.status === "failed"
      ? "暂时无法读取"
      : "正在读取…";

  function selectItem(itemId: string) {
    lastDetailIdRef.current = itemId;
    router.push(`${pathname}?item=${encodeURIComponent(itemId)}`, { scroll: false });
  }

  function goBackToList() {
    autoSelectedRef.current = true;
    router.replace(pathname, { scroll: false });
  }

  function openFilter() {
    setDraft(feed.query);
    setFilterOpen(true);
  }

  function applyFilter() {
    const next = applyQueryPatch(currentQueryRef.current, draft);
    feed.setQuery({
      q: next.q,
      city: next.city,
      unknownCity: next.unknownCity,
      intent: next.intent,
      due: next.due,
      sort: next.sort,
      group: null,
      view: next.view,
    });
    setFilterOpen(false);
  }

  function resetFilter() {
    setDraft(emptyDraft(currentQueryRef.current.view));
  }

  const activeFilters = [
    feed.query.q ? `“${feed.query.q}”` : null,
    feed.query.unknownCity ? "城市待核验" : feed.query.city ? `城市：${feed.query.city}` : null,
    feed.query.intent ? `意图：${INTENTS.find((item) => item.value === feed.query.intent)?.label ?? feed.query.intent}` : null,
    feed.query.due ? `截止：${feed.query.due}` : null,
  ].filter(Boolean);

  const clearFilters = () => {
    feed.setQuery({ q: "", city: "", unknownCity: false, intent: null, due: null, group: null });
  };

  const previewNoteText = note && detail
    ? note.text
    : null;

  return (
    <div className="farm-discover space-y-3">
      <Card className="farm-panel">
        <CardContent className="space-y-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="farm-kicker">DISCOVER · 科研机会</p>
              <h1 className="farm-display text-xl font-semibold text-[var(--farm-ink)]">探索</h1>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {feed.lastSuccessAt && (
                <span className="text-[11px] text-[var(--farm-muted)]">
                  上次读取 {new Date(feed.lastSuccessAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                </span>
              )}
              <Button type="button" variant="outline" className="min-h-11 px-3 text-xs" onClick={openFilter}>
                筛选
              </Button>
            </div>
          </div>
          <p className="text-sm text-[var(--farm-ink)]" role="status">{headline}</p>
          {page?.latest && page.latest.status === "complete" && page.latest.delivery === "failed" && (
            <p className="text-xs text-[var(--farm-warning)]">飞书发送失败，不影响查看已同步内容。</p>
          )}
          {page?.latest && page.latest.status !== "failed" && page.latest.ok === null && (
            <p className="text-xs text-[var(--farm-muted)]">覆盖未知</p>
          )}
          {page?.latest && page.latest.reportDay !== day && (
            <p className="text-xs text-[var(--farm-muted)]">最新报告日：{page.latest.reportDay}</p>
          )}
          {page?.lastUsableAt && page.latest?.status === "failed" && (
            <p className="text-xs text-[var(--farm-muted)]">上次可用：{page.lastUsableAt}</p>
          )}
          {page?.savedDeadlineChanges ? (
            <p className="text-xs text-[var(--farm-muted)]">收藏公告中有 {page.savedDeadlineChanges} 条今日截止/内容变化</p>
          ) : null}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="视图">
            {VIEWS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={feed.query.view === item.id}
                onClick={() => feed.setQuery({ view: item.id, group: null })}
                className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)]"
              >
                {item.label}
              </button>
            ))}
          </div>
          {feed.query.view === "brief" && page?.briefCounts && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="简报分组">
              {GROUPS.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  aria-pressed={feed.query.group === group.id}
                  onClick={() => feed.setQuery({ group: feed.query.group === group.id ? null : group.id })}
                  className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)]"
                >
                  {group.label} {(page.briefCounts as Record<string, number>)[group.id] ?? 0}
                </button>
              ))}
            </div>
          )}
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[var(--farm-muted)]">已选条件：{activeFilters.join(" · ")}</span>
              <button type="button" onClick={clearFilters} className="min-h-9 underline text-[var(--farm-green)]">
                清空条件
              </button>
            </div>
          )}
          {page && <p className="text-xs text-[var(--farm-muted)]">匹配 {page.matched} 条公告</p>}
        </CardContent>
      </Card>

      <div className="grid gap-3 lg:grid-cols-[53fr_47fr]">
        <div className="space-y-2">
          {feed.error && (
            <div className="farm-alert-error px-3 py-2 text-xs" role="alert">
              {feed.error}
              <button type="button" className="ml-2 underline" onClick={feed.reload}>重新读取</button>
            </div>
          )}
          {feed.stale && (
            <p className="text-xs text-[var(--farm-muted)]">当前显示的是上次成功读取的内容，只读；恢复连接后请重新读取。</p>
          )}
          {(pending || notice) && (
            <div className="farm-alert-error flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs" role="alert">
              <span>{pending ? "变更结果待确认，请核对原操作；不会自动重试" : notice}</span>
              {pending && (
                <button type="button" onClick={() => void verifyPending()} disabled={verifying} className="min-h-9 underline disabled:opacity-50">
                  {verifying ? "核对中…" : "核对结果"}
                </button>
              )}
            </div>
          )}
          {feed.status === "loading" && <p className="py-6 text-center text-sm text-[var(--farm-muted)]">正在读取…</p>}
          {feed.status === "failed" && !page && (
            <Card className="farm-panel">
              <CardContent className="p-6 text-center text-sm text-[var(--farm-muted)]">
                暂时无法读取探索内容，不会触发新一轮检索。
                <button type="button" className="ml-2 underline" onClick={feed.reload}>重新读取</button>
              </CardContent>
            </Card>
          )}
          {page && page.items.length === 0 && feed.status === "ready" && (
            <Card className="farm-panel">
              <CardContent className="p-6 text-center text-sm text-[var(--farm-muted)]">
                暂无符合条件的简报条目
                {feed.query.view === "brief" && (
                  <button type="button" className="ml-2 underline" onClick={() => feed.setQuery({ view: "all", group: null })}>
                    查看全部
                  </button>
                )}
              </CardContent>
            </Card>
          )}
          {page && page.items.map((item) => (
            <div
              key={item.itemId}
              data-item-id={item.itemId}
              className={`rounded-2xl border p-3 ${selectedId === item.itemId ? "border-[var(--farm-green)]" : "border-[var(--farm-line)]"} bg-[var(--farm-paper)]`}
            >
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => selectItem(item.itemId)} className="min-h-11 min-w-0 flex-1 text-left">
                  <span className="block text-sm font-semibold text-[var(--farm-ink)]">{item.title}</span>
                  <span className="mt-0.5 block text-xs text-[var(--farm-muted)]">
                    {item.org} · {item.city ?? "城市待核验"} · {deadlineLabel(item)}
                  </span>
                </button>
                {writeEnabled && (
                  <button
                    type="button"
                    aria-pressed={item.saved}
                    aria-label={`${item.saved ? "取消收藏" : "收藏"}「${item.title}」`}
                    disabled={busy}
                    onClick={() => void submitCommand(item, "save", !item.saved)}
                    className="min-h-11 min-w-11 rounded-xl border border-[var(--farm-line)] px-2 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
                  >
                    {item.saved ? "已收藏" : "收藏"}
                  </button>
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-[var(--farm-muted)]">
                {item.briefGroup && <span>{GROUPS.find((g) => g.id === item.briefGroup)?.label}</span>}
                {item.intent !== "none" && <span>{INTENTS.find((i) => i.value === item.intent)?.label}</span>}
                <span>{readStateLabel(item.readState)}</span>
                {item.todayMention && <span>今日日报</span>}
                {item.changed && <span>截止/内容有变更</span>}
                {item.positionCount > 0 && <span>已确认 {item.positionCount} 个职位</span>}
              </div>
            </div>
          ))}
          {page?.next && (
            <Button type="button" variant="outline" className="min-h-11 w-full" onClick={feed.loadMore} disabled={feed.refreshing}>
              {feed.refreshing ? "加载中…" : "加载更多"}
            </Button>
          )}
        </div>

        <div className={`${selectedId ? "block" : "hidden"} lg:block`}>
          {selectedId && detailState.status !== "ready" && detailState.status !== "loading" && (
            <Card className="farm-panel">
              <CardContent className="space-y-2 p-4 text-sm text-[var(--farm-muted)]">
                <p>{detailState.errorCode === "NOT_FOUND" ? "未找到这条公告，可能已被筛选或更新。" : "暂时无法读取这条公告。"}</p>
                <div className="flex flex-wrap gap-3 text-xs">
                  <button type="button" className="min-h-11 underline" onClick={goBackToList}>返回列表</button>
                  <button type="button" className="min-h-11 underline" onClick={detailState.refresh}>重新读取</button>
                </div>
              </CardContent>
            </Card>
          )}
          {detail && (
            <section aria-label="公告详情">
            <Card className="farm-panel">
              <CardContent className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-2 lg:hidden">
                  <button type="button" onClick={goBackToList} className="min-h-11 text-xs text-[var(--farm-green)] underline">
                    ← 返回列表
                  </button>
                </div>
                <div>
                  <h2 className="farm-display text-lg font-semibold text-[var(--farm-ink)]">{detail.title}</h2>
                  <p className="text-xs text-[var(--farm-muted)]">{detail.org} · {detail.city ?? "城市待核验"}</p>
                </div>
                {detail.changed && (
                  <p className="rounded-xl border border-[var(--farm-warning-line)] bg-[var(--farm-warning-bg)] px-3 py-2 text-xs text-[var(--farm-warning)]">
                    {detail.previousDeadlineRaw || detail.deadlineRaw
                      ? `截止/内容有修订：${detail.previousDeadlineRaw ?? "未知"} → ${detail.deadlineRaw ?? "未知"}`
                      : "标题或机构有修订，请在原公告核实。"}
                  </p>
                )}
                <dl className="space-y-1 text-xs text-[var(--farm-ink)]">
                  <div><dt className="inline text-[var(--farm-muted)]">截止：</dt><dd className="inline">{deadlineLabel(detail)}</dd></div>
                  <div><dt className="inline text-[var(--farm-muted)]">首次发现：</dt><dd className="inline">{detail.firstSeenDate}</dd></div>
                  <div><dt className="inline text-[var(--farm-muted)]">独立核验：</dt><dd className="inline">{detail.verifiedAt ?? "未独立核验"}</dd></div>
                  {detail.previousDeadlineRaw && (
                    <div><dt className="inline text-[var(--farm-muted)]">上次截止：</dt><dd className="inline">{detail.previousDeadlineRaw}</dd></div>
                  )}
                  {detail.changedOn && (
                    <div><dt className="inline text-[var(--farm-muted)]">修订报告日：</dt><dd className="inline">{detail.changedOn}</dd></div>
                  )}
                  {detail.evidence && (
                    <div>
                      <dt className="text-[var(--farm-muted)]">日报证据（{detail.evidence.reportDay} · 第 {detail.evidence.line} 行）</dt>
                      <dd>{detail.evidence.city ?? "城市待核验"} · {detail.evidence.requirement ?? "要求待核验"}</dd>
                    </div>
                  )}
                </dl>
                {sourceLink(detail.sourceUrl) ? (
                  <a
                    href={sourceLink(detail.sourceUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block min-h-11 text-xs text-[var(--farm-green)] underline"
                  >
                    查看原公告（{new URL(sourceLink(detail.sourceUrl)!).hostname}）
                  </a>
                ) : (
                  <p className="text-xs text-[var(--farm-muted)]">来源链接待核验，暂不可打开。</p>
                )}

                <div className="flex flex-wrap gap-2">
                  {writeEnabled ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        aria-pressed={detail.saved}
                        className="min-h-11 px-3 text-xs"
                        disabled={busy}
                        onClick={() => void submitCommand(detail, "save", !detail.saved)}
                      >
                        {detail.saved ? "已收藏" : "收藏"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        aria-pressed={detail.readState === "later"}
                        className="min-h-11 px-3 text-xs"
                        disabled={busy}
                        onClick={() => void submitCommand(detail, "read", detail.readState === "later" ? "unread" : "later")}
                      >
                        {detail.readState === "later" ? "移出稍后读" : "稍后读"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        aria-pressed={detail.readState === "read"}
                        className="min-h-11 px-3 text-xs"
                        disabled={busy}
                        onClick={() => void submitCommand(detail, "read", detail.readState === "read" ? "unread" : "read")}
                      >
                        {detail.readState === "read" ? "标未读" : "标已读"}
                      </Button>
                    </>
                  ) : (
                    <p className="text-xs text-[var(--farm-muted)]">
                      当前为只读模式：{detail.saved ? "已收藏" : "未收藏"} · {readStateLabel(detail.readState)}
                    </p>
                  )}
                </div>

                <div>
                  <p className="text-xs font-semibold text-[var(--farm-ink)]">我的意图</p>
                  <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="我的意图">
                    {INTENTS.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        aria-pressed={detail.intent === item.value}
                        disabled={!writeEnabled || busy}
                        onClick={() => void submitCommand(detail, "intent", item.value as IntentValue)}
                        className="min-h-11 rounded-xl border border-[var(--farm-line)] px-2 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--farm-muted)]">
                    {writeEnabled
                      ? "意图只用于筛选与简报，不启动调查、投递或任务；暂不考虑会移出简报。"
                      : "当前为只读模式，意图不可修改。"}
                  </p>
                </div>

                <div>
                  <p className="text-xs font-semibold text-[var(--farm-ink)]">
                    已确认职位 · {detail.positionCount}
                  </p>
                  <ul className="mt-1 space-y-1">
                    {detail.positions.map((position) => (
                      <li
                        key={position.positionId}
                        data-position-id={position.positionId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--farm-line)] px-3 py-2 text-xs"
                      >
                        <span>
                          {position.label}
                          {position.hasReference ? " · 已有关联申请引用" : ""}
                        </span>
                        {writeEnabled && !position.hasReference && sourceLink(detail.sourceUrl) && (
                          <button
                            type="button"
                            className="min-h-9 underline"
                            onClick={() => {
                              try {
                                setNote({
                                  label: position.label,
                                  text: previewNote({
                                    positionId: position.positionId,
                                    source: detail.sourceUrl,
                                    city: detail.city,
                                    deadlineDate: detail.deadlineDate,
                                  }),
                                });
                              } catch {
                                toast.info("当前信息不足，无法生成预览");
                              }
                            }}
                          >
                            申请笔记预览
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {detail.positions.length === 0 && (
                    <p className="mt-1 text-[11px] text-[var(--farm-muted)]">尚未拆分。请核实原文，不把公告当成一个职位。</p>
                  )}
                  {writeEnabled && (
                    <div className="mt-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setPositionError(null);
                          setPositionOpen(true);
                        }}
                        className="min-h-11 text-xs text-[var(--farm-green)] underline disabled:opacity-50"
                      >
                        ＋ 确认职位
                      </button>
                    </div>
                  )}
                  <p className="mt-1 text-[11px] text-[var(--farm-muted)]">申请进度由你在 Obsidian 管理。</p>
                </div>
              </CardContent>
            </Card>
            </section>
          )}
        </div>
      </div>
      <FilterDialog
        open={filterOpen}
        draft={draft}
        onChange={setDraft}
        onCancel={() => setFilterOpen(false)}
        onReset={resetFilter}
        onApply={applyFilter}
      />
      <PreviewDialog
        open={note !== null && detail !== null}
        noteText={previewNoteText ?? ""}
        title="申请笔记预览"
        positionLabel={note?.label ?? ""}
        sourceTitle={detail?.title ?? ""}
        onClose={() => setNote(null)}
      />
      {positionOpen && detail !== null && (
        <PositionDialog
          open
          sourceTitle={detail.title}
          submitting={busy}
          error={positionError}
          onCancel={() => {
            setPositionOpen(false);
            setPositionError(null);
          }}
          onConfirm={(label) => {
            if (!detail || busy) return;
            setPositionOpen(false);
            setPositionError(null);
            void submitCommand(detail, "position", label);
          }}
        />
      )}
    </div>
  );
}
