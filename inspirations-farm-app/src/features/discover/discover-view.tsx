"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { summary, sourceLink, previewNote } from "@/features/discover/model";
import {
  EMPTY_QUERY,
  checkFeedReceipt,
  sendFeedCommand,
  useFeed,
  useFeedDetail,
  type FeedQueryState,
} from "@/features/discover/use-feed";
import type { FeedDetail } from "@/lib/feed-contract";
import { toast } from "@/components/app-shell/toast";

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

const DUES = [
  { value: "", label: "不限截止" },
  { value: "week", label: "七日内" },
  { value: "future", label: "其他未来日期" },
  { value: "filled", label: "招满即止" },
  { value: "long", label: "长期有效" },
  { value: "unknown", label: "日期待核验" },
  { value: "past", label: "已截止" },
];

function deadlineLabel(detail: FeedDetail): string {
  if (detail.deadlineKind === "long_term") return "长期有效";
  if (detail.deadlineKind === "until_filled") return "招满即止";
  if (detail.deadlineKind === "unknown") return "日期待核验";
  return detail.deadlineDate ?? "日期待核验";
}

export function DiscoverView({ feedEnabled, writeEnabled }: { feedEnabled: boolean; writeEnabled: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const selectedId = searchParams.get("item");
  const feed = useFeed(feedEnabled);
  const detailState = useFeedDetail(feedEnabled, selectedId, feed.page?.snapshot ?? null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draft, setDraft] = useState<FeedQueryState>(EMPTY_QUERY);
  const [pending, setPending] = useState<{ itemId: string; operationId: string; action: string; value: unknown; baseRevision: number; sourceRevision: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [noteText, setNoteText] = useState<string | null>(null);
  const [positionDraft, setPositionDraft] = useState("");
  const [positionOpen, setPositionOpen] = useState(false);
  const detail = detailState.detail;

  useEffect(() => {
    if (!feedEnabled) return;
    if (!selectedId && feed.page?.items.length && window.matchMedia("(min-width: 801px)").matches) {
      const first = feed.page.items[0];
      router.replace(`${pathname}?item=${encodeURIComponent(first.itemId)}`, { scroll: false });
    }
  }, [feed.page, feedEnabled, pathname, router, selectedId]);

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
  const headline = page ? summary(day, page.latest ? {
    reportDay: page.latest.reportDay, status: page.latest.status,
    delivery: page.latest.delivery, reported: page.latest.reported,
  } : null, page.todayMentions) : "正在读取…";

  function selectItem(itemId: string) {
    router.push(`${pathname}?item=${encodeURIComponent(itemId)}`, { scroll: false });
  }

  async function submitCommand(item: FeedDetail, action: "save" | "read" | "intent" | "position", value: unknown) {
    if (!writeEnabled || busy || pending) return;
    setBusy(true);
    const result = await sendFeedCommand({
      itemId: item.itemId, action, value,
      baseRevision: item.userRevision, sourceRevision: item.sourceRevision,
    });
    setBusy(false);
    if (result.ok) {
      toast.success("已保存");
      detailState.reload();
      feed.reload();
      return;
    }
    if (result.pending) {
      setPending({
        itemId: item.itemId, operationId: result.operationId ?? "pending", action, value,
        baseRevision: item.userRevision, sourceRevision: item.sourceRevision,
      });
      toast.info("结果待确认，请核对；不会自动重试");
      return;
    }
    toast.info(result.code === "REVISION_CONFLICT" ? "内容已更新，请重新确认" : "操作未接受");
    detailState.reload();
    feed.reload();
  }

  async function verifyPending() {
    if (!pending) return;
    const result = await checkFeedReceipt(pending.itemId, pending.operationId);
    if (!result.ok) {
      toast.info("结果仍未确认，请稍后再核对");
      return;
    }
    setPending(null);
    detailState.reload();
    feed.reload();
  }

  function openFilter() {
    setDraft(feed.query);
    setFilterOpen(true);
  }

  function applyFilter() {
    feed.setQuery(draft);
    setFilterOpen(false);
  }

  function resetFilter() {
    setDraft({ ...EMPTY_QUERY, view: feed.query.view });
  }

  const filterDialog = filterOpen ? (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] lg:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="discover-filter-title"
    >
      <div className="max-h-[calc(100dvh-1rem)] w-full max-w-[28rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 lg:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 id="discover-filter-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">筛选</h2>
          <button type="button" onClick={() => setFilterOpen(false)} aria-label="关闭筛选" className="flex size-11 items-center justify-center rounded-xl">✕</button>
        </div>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          关键词
          <Input value={draft.q} maxLength={64} onChange={(e) => setDraft({ ...draft, q: e.target.value })} className="farm-input mt-1 h-11" />
        </label>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          城市
          <Input value={draft.city} maxLength={40} disabled={draft.unknownCity} onChange={(e) => setDraft({ ...draft, city: e.target.value })} className="farm-input mt-1 h-11" />
        </label>
        <label className="mt-2 flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={draft.unknownCity} onChange={(e) => setDraft({ ...draft, unknownCity: e.target.checked, city: e.target.checked ? "" : draft.city })} />
          城市待核验
        </label>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          我的意图
          <select value={draft.intent ?? ""} onChange={(e) => setDraft({ ...draft, intent: e.target.value || null })} className="farm-input mt-1 h-11 w-full">
            <option value="">不限</option>
            {INTENTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          截止类型
          <select value={draft.due ?? ""} onChange={(e) => setDraft({ ...draft, due: e.target.value || null })} className="farm-input mt-1 h-11 w-full">
            {DUES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        {draft.view !== "brief" && (
          <label className="mt-3 block text-xs text-[var(--farm-muted)]">
            排序
            <select value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: e.target.value as "recent" | "deadline" })} className="farm-input mt-1 h-11 w-full">
              <option value="recent">最近更新</option>
              <option value="deadline">截止优先</option>
            </select>
          </label>
        )}
        <div className="mt-4 flex justify-between gap-2">
          <Button type="button" variant="outline" className="h-11 px-4" onClick={resetFilter}>清空</Button>
          <Button type="button" className="farm-primary-button h-11 px-4" onClick={applyFilter}>应用筛选</Button>
        </div>
      </div>
    </div>
  ) : null;

  const previewDialog = noteText !== null && detail ? (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] lg:items-center" role="dialog" aria-modal="true" aria-labelledby="discover-preview-title">
      <div className="max-h-[calc(100dvh-1rem)] w-full max-w-[34rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 lg:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 id="discover-preview-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">申请笔记预览</h2>
          <button type="button" aria-label="关闭预览" onClick={() => setNoteText(null)} className="flex size-11 items-center justify-center rounded-xl">✕</button>
        </div>
        <p className="mt-1 text-xs text-[var(--farm-muted)]">仅预览文本，不会自动创建或覆盖文件。</p>
        <textarea readOnly value={noteText} rows={14} className="farm-input mt-2 w-full font-mono text-xs" aria-label="申请笔记内容" />
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" className="farm-primary-button h-11 px-4" onClick={async () => {
            try { await navigator.clipboard.writeText(noteText); toast.success("已复制"); }
            catch { toast.info("复制失败，请手动全选复制"); }
          }}>复制文本</Button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="farm-discover space-y-3">
      <Card className="farm-panel">
        <CardContent className="space-y-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="farm-kicker">DISCOVER · 科研机会</p>
              <h1 className="farm-display text-xl font-semibold text-[var(--farm-ink)]">探索</h1>
            </div>
            <Button type="button" variant="outline" className="min-h-11 px-3 text-xs" onClick={openFilter}>筛选</Button>
          </div>
          <p className="text-sm text-[var(--farm-ink)]" role="status">{headline}</p>
          {page?.latest && page.latest.status === "complete" && page.latest.delivery === "failed" && (
            <p className="text-xs text-[var(--farm-warning)]">飞书发送失败，不影响查看已同步内容。</p>
          )}
          {page?.latest && page.latest.status !== "failed" && page.latest.ok === null && (
            <p className="text-xs text-[var(--farm-muted)]">覆盖未知</p>
          )}
          {page?.lastUsableAt && page.latest?.status === "failed" && (
            <p className="text-xs text-[var(--farm-muted)]">上次可用：{page.lastUsableAt}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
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
          {pending && (
            <div className="farm-alert-error flex items-center justify-between px-3 py-2 text-xs" role="alert">
              <span>变更结果待确认，请核对原操作</span>
              <button type="button" onClick={() => void verifyPending()} className="underline">核对结果</button>
            </div>
          )}
          {feed.status === "loading" && <p className="py-6 text-center text-sm text-[var(--farm-muted)]">正在读取…</p>}
          {page && page.items.length === 0 && feed.status === "ready" && (
            <Card className="farm-panel"><CardContent className="p-6 text-center text-sm text-[var(--farm-muted)]">暂无符合条件的简报条目</CardContent></Card>
          )}
          {page && page.items.map((item) => (
            <div key={item.itemId} className={`rounded-2xl border p-3 ${selectedId === item.itemId ? "border-[var(--farm-green)]" : "border-[var(--farm-line)]"} bg-[var(--farm-paper)]`}>
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => selectItem(item.itemId)} className="min-h-11 min-w-0 flex-1 text-left">
                  <span className="block text-sm font-semibold text-[var(--farm-ink)]">{item.title}</span>
                  <span className="mt-0.5 block text-xs text-[var(--farm-muted)]">
                    {item.org} · {item.city ?? "城市待核验"} · {
                      item.deadlineKind === "long_term" ? "长期有效" :
                      item.deadlineKind === "until_filled" ? "招满即止" :
                      item.deadlineKind === "unknown" ? "日期待核验" : (item.deadlineDate ?? "日期待核验")
                    }
                  </span>
                </button>
                {writeEnabled && (
                  <button
                    type="button"
                    aria-pressed={item.saved}
                    aria-label={`收藏「${item.title}」`}
                    disabled={busy || !!pending}
                    onClick={() => void submitCommand({
                      ...item,
                      asOfDay: page?.asOfDay ?? "",
                      snapshot: page?.snapshot ?? "",
                      sourceUrl: "",
                      verifiedAt: null,
                      deadlineRaw: null,
                      previousDeadlineRaw: null,
                      changedOn: null,
                      evidence: null,
                      positions: [],
                    }, "save", !item.saved)}
                    className="min-h-11 min-w-11 rounded-xl border border-[var(--farm-line)] text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
                  >
                    {item.saved ? "已收藏" : "收藏"}
                  </button>
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-[var(--farm-muted)]">
                {item.briefGroup && <span>{GROUPS.find((g) => g.id === item.briefGroup)?.label}</span>}
                {item.intent !== "none" && <span>{INTENTS.find((i) => i.value === item.intent)?.label}</span>}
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

        <div>
          {selectedId && detailState.status === "failed" && (
            <Card className="farm-panel"><CardContent className="p-4 text-sm text-[var(--farm-muted)]">未找到这条公告，可能已被筛选或更新。</CardContent></Card>
          )}
          {detail && (
            <Card className="farm-panel">
              <CardContent className="space-y-3 p-4">
                <div>
                  <h2 className="farm-display text-lg font-semibold text-[var(--farm-ink)]">{detail.title}</h2>
                  <p className="text-xs text-[var(--farm-muted)]">{detail.org} · {detail.city ?? "城市待核验"}</p>
                </div>
                <dl className="space-y-1 text-xs text-[var(--farm-ink)]">
                  <div><dt className="inline text-[var(--farm-muted)]">截止：</dt><dd className="inline">{deadlineLabel(detail)}</dd></div>
                  <div><dt className="inline text-[var(--farm-muted)]">首次发现：</dt><dd className="inline">{detail.firstSeenDate}</dd></div>
                  <div><dt className="inline text-[var(--farm-muted)]">独立核验：</dt><dd className="inline">{detail.verifiedAt ?? "未独立核验"}</dd></div>
                  {detail.previousDeadlineRaw && (
                    <div><dt className="inline text-[var(--farm-muted)]">上次截止：</dt><dd className="inline">{detail.previousDeadlineRaw}</dd></div>
                  )}
                  {detail.evidence && (
                    <div>
                      <dt className="text-[var(--farm-muted)]">日报证据（{detail.evidence.reportDay} · 第 {detail.evidence.line} 行）</dt>
                      <dd>{detail.evidence.city ?? "城市待核验"} · {detail.evidence.requirement ?? "要求待核验"}</dd>
                    </div>
                  )}
                </dl>
                {sourceLink(detail.sourceUrl) ? (
                  <a href={sourceLink(detail.sourceUrl)!} target="_blank" rel="noopener noreferrer" className="inline-block min-h-11 text-xs text-[var(--farm-green)] underline">
                    查看原公告
                  </a>
                ) : (
                  <p className="text-xs text-[var(--farm-muted)]">来源链接待核验，暂不可打开。</p>
                )}

                <div>
                  <p className="text-xs font-semibold text-[var(--farm-ink)]">我的意图</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {INTENTS.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        aria-pressed={detail.intent === item.value}
                        disabled={!writeEnabled || busy || !!pending}
                        onClick={() => void submitCommand(detail, "intent", item.value)}
                        className="min-h-11 rounded-xl border border-[var(--farm-line)] px-2 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--farm-muted)]">意图只用于筛选与简报，不触发调研、申请或任务。</p>
                </div>

                {writeEnabled && (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" className="min-h-11 px-3 text-xs" disabled={busy || !!pending} onClick={() => void submitCommand(detail, "save", !detail.saved)}>
                      {detail.saved ? "取消收藏" : "收藏"}
                    </Button>
                    <Button type="button" variant="outline" className="min-h-11 px-3 text-xs" disabled={busy || !!pending} onClick={() => void submitCommand(detail, "read", detail.readState === "later" ? "unread" : "later")}>
                      {detail.readState === "later" ? "移出稍后读" : "稍后读"}
                    </Button>
                    <Button type="button" variant="outline" className="min-h-11 px-3 text-xs" disabled={busy || !!pending} onClick={() => void submitCommand(detail, "read", "read")}>
                      标已读
                    </Button>
                  </div>
                )}

                <div>
                  <p className="text-xs font-semibold text-[var(--farm-ink)]">已确认职位 · {detail.positions.length}</p>
                  <ul className="mt-1 space-y-1">
                    {detail.positions.map((position) => (
                      <li key={position.positionId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--farm-line)] px-3 py-2 text-xs">
                        <span>{position.label}{position.hasReference ? " · 已有关联申请引用" : ""}</span>
                        {writeEnabled && !position.hasReference && sourceLink(detail.sourceUrl) && (
                          <button
                            type="button"
                            className="min-h-9 underline"
                            onClick={() => {
                              try {
                                setNoteText(previewNote({
                                  positionId: position.positionId,
                                  source: detail.sourceUrl,
                                  city: detail.city,
                                  deadlineDate: detail.deadlineDate,
                                }));
                              } catch { toast.info("当前信息不足，无法生成预览"); }
                            }}
                          >
                            申请笔记预览
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {writeEnabled && (
                    <div className="mt-2">
                      {!positionOpen ? (
                        <button type="button" onClick={() => { setPositionOpen(true); setPositionDraft(""); }} className="text-xs text-[var(--farm-green)] underline">
                          确认一个职位
                        </button>
                      ) : (
                        <div className="space-y-2 rounded-xl border border-[var(--farm-line)] p-2">
                          <p className="text-[11px] text-[var(--farm-muted)]">仅确认本人核实的职位，不会创建申请。</p>
                          <Input value={positionDraft} maxLength={64} onChange={(e) => setPositionDraft(e.target.value)} placeholder="职位名称或原文编号" className="farm-input h-11 text-sm" />
                          <div className="flex gap-2">
                            <Button type="button" variant="outline" className="h-10 px-3 text-xs" onClick={() => setPositionOpen(false)}>取消</Button>
                            <Button
                              type="button"
                              className="farm-primary-button h-10 px-3 text-xs"
                              disabled={!positionDraft.trim() || busy || !!pending}
                              onClick={async () => { await submitCommand(detail, "position", positionDraft.trim()); setPositionOpen(false); }}
                            >
                              确认职位
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      {filterDialog}
      {previewDialog}
    </div>
  );
}
