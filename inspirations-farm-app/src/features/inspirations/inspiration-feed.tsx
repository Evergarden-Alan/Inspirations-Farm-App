"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Lightbulb, Trash2, Send, MessageSquarePlus, Loader2, ChevronDown, ChevronUp, MoreHorizontal, Search, Sprout, X } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { getSurvivalLabel, getSurvivalColor } from "@/lib/time";
import { apiFetch, apiOperation, AuthError, getOperationStatus } from "@/lib/api";
import { createRequestGate } from "@/lib/request-generation";
import { PendingOperationNotice } from "@/components/pending-operation-notice";
import { usePendingOperations, type OperationIntent } from "@/lib/use-pending-operations";
import {
  createSourceId,
  DAILY_UPDATED_EVENT,
  INSPIRATION_UPDATED_EVENT,
  type DailyUpdatedDetail,
  type InspirationUpdatedDetail,
} from "@/lib/content-events";
import { toast } from "@/components/app-shell/toast";
import { useLogicalDay } from "@/components/app-shell/logical-day-provider";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { VirtualizedList } from "@/components/virtualized-list";
import { PriorityPicker, type Priority } from "@/components/priority-picker";

// ── Shared prose class string ──────────────────────────────
const PROSE_CN =
  "farm-prose prose prose-sm max-w-none break-words " +
  "prose-p:my-0.5 prose-p:leading-relaxed prose-p:text-xs " +
  "prose-ul:my-0.5 prose-ol:my-0.5 " +
  "prose-li:my-1 prose-li:text-xs prose-li:leading-relaxed " +
  "prose-code:text-[11px] prose-code:font-mono prose-code:before:content-none prose-code:after:content-none " +
  "prose-pre:text-xs prose-pre:my-1 " +
  "prose-strong:font-semibold " +
  "prose-headings:my-1 prose-headings:text-sm prose-headings:font-medium " +
  "prose-hr:my-1 " +
  "prose-blockquote:my-1 prose-blockquote:text-xs " +
  "prose-table:text-xs prose-th:text-xs prose-td:text-xs";

const PATCH_PROSE_CN =
  "farm-prose text-xs leading-relaxed prose prose-sm max-w-none break-words " +
  "prose-p:my-0 prose-p:text-xs prose-p:leading-relaxed " +
  "prose-code:text-[11px] prose-code:font-mono prose-code:before:content-none prose-code:after:content-none " +
  "prose-strong:font-semibold " +
  "prose-ul:my-0.5 prose-ol:my-0.5 prose-li:my-0.5 prose-li:text-xs " +
  "prose-hr:my-1 " +
  "prose-blockquote:my-1 prose-blockquote:text-xs";

interface Inspiration {
  name: string;
  path: string;
  sha: string;
  id: string;
  title: string;
  createdAt: string;
  status: string;
  priority: string;
  tags: string[];
  content: string;
  patches?: { time: string; content: string }[];
  parseError?: string;
}

interface InspirationFeedProps {
  initialItems?: Inspiration[];
}

export function InspirationFeed({ initialItems }: InspirationFeedProps = {}) {
  const [content, setContent] = useState("");
  const [items, setItems] = useState<Inspiration[]>(() =>
    initialItems?.filter((item) => item.status !== "completed") ?? []
  );
  const [loading, setLoading] = useState(!initialItems);
  const [submitting, setSubmitting] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [filterPriority, setFilterPriority] = useState("all");
  const [filterTag, setFilterTag] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [newPriority, setNewPriority] = useState<Priority>("p2");
  const [newTags, setNewTags] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();
  const { viewDate } = useLogicalDay();
  const [sourceId] = useState(createSourceId);
  const gateRef = useRef(createRequestGate());
  const archivedGateRef = useRef(createRequestGate());
  const {
    pendingOperations,
    activeOperations,
    acquire,
    markPending,
    release,
    clear,
  } = usePendingOperations();
  const pendingPlant = activeOperations.some(
    (operation) => operation.intentKey === "plant-inspiration"
  );
  const pendingForItem = (itemId: string) =>
    activeOperations.some((operation) => operation.targetId === itemId);
  const feedPending = pendingOperations.filter(
    (operation) =>
      operation.kind !== "addNote" &&
      operation.kind !== "attachImage" &&
      !operation.intentKey.startsWith("capture-sheet:") &&
      !operation.owner?.startsWith("capture-sheet:")
  );

  // ── Fetch list ──────────────────────────────────────
  const fetchItems = useCallback(async () => {
    const token = gateRef.current.begin();
    try {
      const res = await apiFetch("/api/github");
      const data = await res.json();
      if (!gateRef.current.isLatest(token)) return;
      if (data.ok) {
        setItems(
          data.items.filter((i: Inspiration) => i.status !== "completed")
        );
      } else {
        setError(data.error ?? "Failed to load");
      }
    } catch (err) {
      if (gateRef.current.isLatest(token) && !(err instanceof AuthError)) setError("Network error");
    } finally {
      if (gateRef.current.isLatest(token)) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initialFetchTimer = !initialItems
      ? setTimeout(() => void fetchItems(), 0)
      : undefined;

    // Listen for inspiration updates from other components (e.g. task archive)
    function handleUpdate(event: Event) {
      const detail = (event as CustomEvent<InspirationUpdatedDetail>).detail;
      if (detail?.sourceId === sourceId) return;
      void fetchItems();
    }
    window.addEventListener(INSPIRATION_UPDATED_EVENT, handleUpdate);
    return () => {
      if (initialFetchTimer) clearTimeout(initialFetchTimer);
      window.removeEventListener(INSPIRATION_UPDATED_EVENT, handleUpdate);
    };
  }, [fetchItems, initialItems, sourceId]);

  // ── Create inspiration ──────────────────────────────
  async function handlePlant() {
    const text = content.trim();
    if (!text || submitting || verifyingId) return;

    // Input validation: enforce reasonable limits to prevent abuse
    if (text.length > 10000) {
      setError("内容过长（最多 10,000 字符）");
      return;
    }

    // Preprocess tags: split by comma, trim, filter empty
    const tags = newTags
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);

    // Validate tag count and length
    if (tags.length > 10) {
      setError("标签过多（最多 10 个）");
      return;
    }
    if (tags.some((t) => t.length > 50)) {
      setError("标签过长（每个最多 50 字符）");
      return;
    }
    const operation = acquire({
      intentKey: "plant-inspiration",
      kind: "createInspiration",
      draft: content,
    });
    if (!operation) return;

    setSubmitting(true);
    setError(null);

    try {
      const result = await apiOperation(
        "createInspiration",
        {
          content: text,
          priority: newPriority,
          tags,
        },
        { operationId: operation.operationId }
      );
      if (result.state === "pending_verification") {
        markPending(operation);
        return;
      }
      release(operation);
      if (result.ok) {
        if (operation.draft === null || content === operation.draft) {
          setContent("");
          setNewPriority("p2");
          setNewTags("");
        }
        textareaRef.current?.focus();
        await fetchItems();
        router.refresh();
      } else {
        setError(result.error ?? "Failed to create");
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setSubmitting(false);
    }
  }

  // ── Mark complete ───────────────────────────────────
  async function handleComplete(item: Inspiration) {
    const operation = acquire({
      intentKey: `status:complete:${item.id}`,
      kind: "setInspirationStatus",
      targetId: item.id,
    });
    if (!operation) return;
    setActionLoading(item.sha);
    setError(null);
    try {
      const result = await apiOperation(
        "setInspirationStatus",
        { status: "completed" },
        { operationId: operation.operationId, targetId: item.id, baseRevision: item.sha },
      );
      if (result.state === "pending_verification") {
        markPending(operation);
        return;
      }
      release(operation);
      if (result.ok) {
        if (result.state === "duplicate" || result.state === "noop") {
          await fetchItems();
        } else {
          setItems((prev) => prev.filter((i) => i.sha !== item.sha));
          toast.success("灵感已完成 ✓");
        }
      } else {
        toast.error(result.error ?? "Failed to update");
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setActionLoading(null);
    }
  }

  // ── Archive with persistent restore list ────────────
  const [archivedItems, setArchivedItems] = useState<Inspiration[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [permanentDeleteFor, setPermanentDeleteFor] = useState<Inspiration | null>(null);

  async function fetchArchived() {
    const token = archivedGateRef.current.begin();
    setArchivedLoading(true);
    try {
      const res = await apiFetch("/api/github?archived=1");
      const data = await res.json();
      if (!archivedGateRef.current.isLatest(token)) return;
      if (data.ok) setArchivedItems(data.items ?? []);
      else setError(data.error ?? "Failed to load archived items");
    } catch (err) {
      if (!(err instanceof AuthError)) setError("Network error");
    } finally {
      if (archivedGateRef.current.isLatest(token)) setArchivedLoading(false);
    }
  }

  async function toggleArchived() {
    const next = !showArchived;
    setShowArchived(next);
    if (next) await fetchArchived();
  }

  async function handleArchive(item: Inspiration) {
    const operation = acquire({
      intentKey: `status:archive:${item.id}`,
      kind: "setInspirationStatus",
      targetId: item.id,
    });
    if (!operation) return;
    setActionLoading(item.sha);
    setError(null);
    try {
      const result = await apiOperation(
        "setInspirationStatus",
        { status: "completed" },
        { operationId: operation.operationId, targetId: item.id, baseRevision: item.sha },
      );
      if (result.state === "pending_verification") {
        markPending(operation);
        return;
      }
      release(operation);
      if (result.ok) {
        if (result.state === "duplicate" || result.state === "noop") {
          await fetchItems();
          if (showArchived) await fetchArchived();
          return;
        }
        const newSha = String(result.result?.sha ?? item.sha);
        setItems((prev) => prev.filter((i) => i.path !== item.path));
        setArchivedItems((prev) =>
          prev.some((entry) => entry.path === item.path)
            ? prev
            : [{ ...item, sha: newSha, status: "completed" }, ...prev]
        );
        setShowArchived(true);
        toast.success(`已归档「${item.title}」`);
      } else {
        toast.error(result.error ?? "归档失败");
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setActionLoading(null);
    }
  }

  async function handleRestoreArchived(item: Inspiration) {
    const operation = acquire({
      intentKey: `status:restore:${item.id}`,
      kind: "setInspirationStatus",
      targetId: item.id,
    });
    if (!operation) return;
    setActionLoading(item.sha);
    setError(null);
    try {
      const result = await apiOperation(
        "setInspirationStatus",
        { status: "active" },
        { operationId: operation.operationId, targetId: item.id, baseRevision: item.sha },
      );
      if (result.state === "pending_verification") {
        markPending(operation);
        return;
      }
      release(operation);
      if (result.ok) {
        setArchivedItems((prev) => prev.filter((entry) => entry.path !== item.path));
        await fetchItems();
        if (result.state === "duplicate" || result.state === "noop") {
          if (showArchived) await fetchArchived();
          return;
        }
        toast.success("已恢复灵感");
      } else {
        toast.error(result.error ?? "恢复失败");
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setActionLoading(null);
    }
  }

  async function execPermanentDelete(item: Inspiration) {
    const operation = acquire({
      intentKey: `delete:${item.id}`,
      kind: "deleteInspiration",
      targetId: item.id,
    });
    if (!operation) return;
    setActionLoading(item.sha);
    setError(null);
    try {
      const result = await apiOperation(
        "deleteInspiration",
        {},
        { operationId: operation.operationId, targetId: item.id, baseRevision: item.sha },
      );
      if (result.state === "pending_verification") {
        setPermanentDeleteFor(null);
        markPending(operation);
        return;
      }
      release(operation);
      if (result.ok) {
        if (result.state === "duplicate" || result.state === "noop") {
          setPermanentDeleteFor(null);
          await fetchItems();
          if (showArchived) await fetchArchived();
          return;
        }
        setItems((prev) => prev.filter((i) => i.path !== item.path));
        setArchivedItems((prev) => prev.filter((i) => i.path !== item.path));
        setPermanentDeleteFor(null);
        toast.success(`已永久删除「${item.title}」`);
      } else {
        toast.error(result.error ?? "永久删除失败");
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setActionLoading(null);
    }
  }

  // ── Auto-resize textarea ────────────────────────────
  function autoResize(el: HTMLTextAreaElement) {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setContent(e.target.value);
    autoResize(e.target);
  }

  // ── Push to daily ────────────────────────────────────
  const [pushingId, setPushingId] = useState<string | null>(null);

  // ── Append patch ─────────────────────────────────────
  const [appendingId, setAppendingId] = useState<string | null>(null);
  const [appendDrafts, setAppendDrafts] = useState<Record<string, string>>({});

  async function handlePushToDaily(item: Inspiration) {
    const date = viewDate;
    const operation = acquire({
      intentKey: `push:${item.id}:${date}`,
      kind: "pushIdeaToDaily",
      targetDate: date,
      targetId: item.id,
    });
    if (!operation) return;
    setPushingId(item.id);
    setError(null);
    try {
      let dailyData: { ok?: boolean; exists?: boolean; sha?: string };
      try {
        const dailyRes = await apiFetch(`/api/daily?date=${encodeURIComponent(date)}`);
        dailyData = await dailyRes.json();
        if (!dailyRes.ok || dailyData.ok !== true) {
          throw new Error("Daily read failed");
        }
      } catch (err) {
        if (err instanceof AuthError) throw err;
        release(operation);
        setError("读取今日日程失败，暂时无法推送");
        return;
      }
      const baseRevision = dailyData.exists ? dailyData.sha ?? null : null;
      const result = await apiOperation(
        "pushIdeaToDaily",
        { ideaId: item.id },
        { operationId: operation.operationId, targetDate: date, targetId: item.id, baseRevision },
      );
      if (result.state === "pending_verification") {
        markPending(operation);
        return;
      }
      release(operation);
      if (result.ok) {
        toast.success("已推送到今日日程 ✓");
        const content = String(result.result?.content ?? "");
        const sha = String(result.result?.sha ?? "");
        const path = String(result.result?.path ?? "");
        if (content && sha && path && result.state !== "duplicate") {
          window.dispatchEvent(
            new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
              detail: { sourceId, date, path, sha, content },
            })
          );
        } else {
          const refreshed = await apiFetch(`/api/daily?date=${encodeURIComponent(date)}`);
          const refreshedData = await refreshed.json();
          if (
            refreshedData.ok &&
            refreshedData.exists &&
            typeof refreshedData.content === "string" &&
            typeof refreshedData.sha === "string" &&
            typeof refreshedData.path === "string"
          ) {
            window.dispatchEvent(
              new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
                detail: {
                  sourceId,
                  date,
                  path: refreshedData.path,
                  sha: refreshedData.sha,
                  content: refreshedData.content,
                },
              })
            );
          }
        }
        router.refresh();
      } else if (result.code === "DUPLICATE_IDEA") {
        toast.info("此灵感已在今日日程中");
      } else {
        setError(result.error ?? "Failed to push");
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setPushingId(null);
    }
  }

  // ── Append patch ─────────────────────────────────────
  async function handleAppend(item: Inspiration) {
    const draftRaw = appendDrafts[item.id] ?? "";
    const text = draftRaw.trim();
    if (!text) return;
    const operation = acquire({
      intentKey: `append:${item.id}`,
      kind: "appendInspirationPatch",
      targetId: item.id,
      draft: draftRaw,
    });
    if (!operation) return;

    setActionLoading(item.sha);
    setError(null);

    try {
      const result = await apiOperation(
        "appendInspirationPatch",
        { content: text },
        { operationId: operation.operationId, targetId: item.id, baseRevision: item.sha },
      );
      if (result.state === "pending_verification") {
        markPending(operation);
        return;
      }
      release(operation);
      if (result.ok) {
        if (operation.draft === null || appendDrafts[item.id] === operation.draft) {
          setAppendDrafts((prev) => {
            const next = { ...prev };
            delete next[item.id];
            return next;
          });
          setAppendingId((current) => current === item.id ? null : current);
        }
        const patch = result.result?.patch as { time: string; content: string } | undefined;
        const sha = String(result.result?.sha ?? item.sha);
        if (result.state !== "noop" && result.state !== "duplicate" && patch) {
          setItems((prev) =>
            prev.map((i) =>
              i.path === item.path
                ? { ...i, patches: [...(i.patches || []), patch], sha }
                : i
            )
          );
        } else {
          await fetchItems();
        }
        router.refresh();
      } else {
        setError(result.error ?? "Failed to append patch");
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setActionLoading(null);
    }
  }

  function handleAppendToggle(item: Inspiration | null) {
    setAppendingId(item?.id ?? null);
  }

  function handleAppendTextChange(itemId: string, text: string) {
    setAppendDrafts((prev) => ({ ...prev, [itemId]: text }));
  }

  async function handleVerifyPending(operation: OperationIntent) {
    if (verifyingId) return;
    setVerifyingId(operation.operationId);
    setError(null);
    try {
      const status = await getOperationStatus(operation.operationId);
      if (status.state !== "committed") {
        setError("结果仍未确认，请稍后重新核对");
        return;
      }
      clear(operation.operationId);
      if (operation.intentKey === "plant-inspiration") {
        if (operation.draft === null || content === operation.draft) {
          setContent("");
          setNewPriority("p2");
          setNewTags("");
        }
        await fetchItems();
        router.refresh();
      } else if (operation.kind === "appendInspirationPatch") {
        const itemId = operation.targetId ?? "";
        if (operation.draft === null || appendDrafts[itemId] === operation.draft) {
          setAppendDrafts((prev) => {
            const next = { ...prev };
            delete next[itemId];
            return next;
          });
          setAppendingId((current) => (current === itemId ? null : current));
        }
        await fetchItems();
      } else if (operation.kind === "pushIdeaToDaily") {
        const targetDate = operation.targetDate;
        if (targetDate) {
          const res = await apiFetch(`/api/daily?date=${encodeURIComponent(targetDate)}`);
          const data = await res.json();
          if (
            data.ok &&
            data.exists &&
            typeof data.content === "string" &&
            typeof data.sha === "string" &&
            typeof data.path === "string"
          ) {
            window.dispatchEvent(
              new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
                detail: {
                  sourceId,
                  date: targetDate,
                  path: data.path,
                  sha: data.sha,
                  content: data.content,
                },
              })
            );
          }
        }
        toast.success("已推送到今日日程 ✓");
        router.refresh();
      } else if (operation.kind === "setInspirationStatus") {
        await fetchItems();
        if (showArchived) await fetchArchived();
        router.refresh();
      } else if (operation.kind === "deleteInspiration") {
        setPermanentDeleteFor((current) =>
          current && current.id === operation.targetId ? null : current
        );
        await fetchItems();
        if (showArchived) await fetchArchived();
        router.refresh();
      }
    } catch (err) {
      if (!(err instanceof AuthError)) setError("核对失败，请稍后重试");
    } finally {
      setVerifyingId(null);
    }
  }

  // ── Filtering ───────────────────────────────────────
  const priorityCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    items.forEach((i) => {
      counts[i.priority] = (counts[i.priority] || 0) + 1;
    });
    return counts;
  }, [items]);

  const allTags = useMemo(
    () => [...new Set(items.flatMap((i) => i.tags || []))].sort(),
    [items]
  );

  const filteredItems = useMemo(() => {
    let result = items;
    if (filterPriority !== "all") {
      result = result.filter((i) => i.priority === filterPriority);
    }
    if (filterTag !== "all") {
      result = result.filter((i) => i.tags?.includes(filterTag));
    }
    // 搜索过滤
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((i) => {
        // 标题匹配
        if (i.title.toLowerCase().includes(q)) return true;
        // 内容匹配
        if (i.content.toLowerCase().includes(q)) return true;
        // 标签匹配
        if (i.tags.some((tag) => tag.toLowerCase().includes(q))) return true;
        // 追加记录匹配
        if (i.patches?.some((p) => p.content.toLowerCase().includes(q))) return true;
        return false;
      });
    }
    return result;
  }, [items, filterPriority, filterTag, searchQuery]);

  // ── Error auto-dismiss (4s) ──────────────────────────
  useEffect(() => {
    if (!error) return;
    const id = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(id);
  }, [error]);

  // ── Ctrl+Enter ──────────────────────────────────────
  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void handlePlant();
    }
  }

  // ── Render ──────────────────────────────────────────
  const plantControlsDisabled = submitting || verifyingId !== null || pendingPlant;

  return (
    <div className="space-y-5 pb-12">
      {/* Section header */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="farm-section-icon">
            <Sprout className="size-5" strokeWidth={1.8} />
          </div>
          <div>
            <p className="farm-kicker mb-0.5">SEED BANK</p>
            <h2 className="farm-display text-2xl font-semibold text-[var(--farm-ink)]">灵感种子库</h2>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {items.length > 0 && (
            <span className="rounded-full border border-[var(--farm-line)] bg-[var(--farm-paper)]/70 px-3 py-1 text-xs tabular-nums text-[var(--farm-muted)]">
              {filteredItems.length !== items.length
                ? `${filteredItems.length} / ${items.length}`
                : `${items.length} 条`}
            </span>
          )}
          <button
            type="button"
            onClick={() => void toggleArchived()}
            aria-pressed={showArchived}
            className="rounded-full border border-[var(--farm-line)] bg-[var(--farm-paper)]/70 px-3 py-1 text-xs text-[var(--farm-muted)] hover:text-[var(--farm-ink)]"
          >
            已归档
          </button>
        </div>
      </div>

      {/* Capture Zone — desktop only; mobile uses FAB */}
      <section className="farm-capture-zone hidden space-y-3 lg:block">
        <div className="flex items-center justify-between">
          <div>
            <p className="farm-display text-lg font-semibold text-[var(--farm-ink)]">种下一个新念头</p>
            <p className="text-xs text-[var(--farm-muted)]">不用完整，先让它有一个落脚处。</p>
          </div>
          <Sprout className="size-5 text-[var(--farm-green)]/70" strokeWidth={1.6} />
        </div>
        <Textarea
          ref={textareaRef}
          placeholder="此刻有什么灵感..."
          rows={3}
          className="farm-input min-h-[92px] resize-none rounded-2xl text-base leading-relaxed"
          value={content}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          disabled={plantControlsDisabled}
        />

        {/* Priority + Tags controls */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <PriorityPicker
            value={newPriority}
            onChange={setNewPriority}
            disabled={plantControlsDisabled}
          />

          {/* Tags input */}
          <Input
            placeholder="标签, 逗号分隔"
            value={newTags}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewTags(e.target.value)}
            disabled={plantControlsDisabled}
            className="farm-input h-9 text-xs sm:max-w-[190px]"
          />
        </div>

        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] tracking-wide text-[var(--farm-muted)]">CTRL + ENTER · 快捷种下</span>
          <Button
            onClick={() => void handlePlant()}
            disabled={plantControlsDisabled || !content.trim()}
            className="farm-primary-button min-h-[44px] gap-1.5 px-5"
          >
            {!submitting && <Sprout className="size-4" />}
            {submitting ? "种下中..." : "种下灵感"}
          </Button>
        </div>
      </section>

      {feedPending.map((operation) => (
        <PendingOperationNotice
          key={operation.operationId}
          operation={operation}
          disabled={submitting || verifyingId !== null}
          onVerify={(record) => void handleVerifyPending(record)}
        />
      ))}

      {/* Error */}
      {error && (
        <p className="farm-alert-error px-3 py-2 text-sm" role="alert">
          {error}
        </p>
      )}

      {/* Search Bar */}
      {items.length > 0 && (
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--farm-muted)]"
            aria-hidden="true"
          />
          <Input
            type="search"
            placeholder="搜索标题、内容、标签..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="farm-input h-11 rounded-xl pl-10 pr-10 text-sm"
            aria-label="搜索灵感"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-[var(--farm-muted)] transition-colors hover:bg-[var(--farm-paper-deep)] hover:text-[var(--farm-ink)]"
              aria-label="清空搜索"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      )}

      {/* Filter Bar */}
      {items.length > 0 && (
        <section className="space-y-2 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)]/60 p-2.5" aria-label="灵感筛选">
          {/* Priority filter — scrollable on mobile */}
          <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pb-0.5 -mx-1 px-1 flex-nowrap sm:flex-wrap">
            <span className="mr-0.5 shrink-0 text-[10px] font-semibold tracking-[0.1em] text-[var(--farm-faint)]">优先级</span>
            {["all", "p0", "p1", "p2", "p3"].map((p) => {
              const active = filterPriority === p;
              const label = p === "all" ? "全部" : p.toUpperCase();
              const count = p === "all" ? items.length : (priorityCounts[p] ?? 0);
              // Hide pills with zero items (except "all")
              if (p !== "all" && count === 0) return null;
              return (
                <button
                  key={p}
                  onClick={() => setFilterPriority(p)}
                  aria-pressed={active}
                  aria-label={p === "all" ? "全部优先级" : `优先级 ${p.toUpperCase()}`}
                  data-priority={p === "all" ? undefined : p}
                  className="farm-filter-pill touch-manipulation"
                >
                  {label}
                  <span className={`text-[10px] tabular-nums ${active ? "opacity-70" : "opacity-50"}`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Tag filter — scrollable on mobile */}
          {allTags.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pb-0.5 -mx-1 px-1 flex-nowrap sm:flex-wrap">
              <span className="mr-0.5 shrink-0 text-[10px] font-semibold tracking-[0.1em] text-[var(--farm-faint)]">标签</span>
              <button
                onClick={() => setFilterTag("all")}
                aria-pressed={filterTag === "all"}
                className="farm-filter-pill touch-manipulation"
              >
                全部
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  onClick={() => setFilterTag(tag)}
                  aria-pressed={filterTag === tag}
                  className="farm-filter-pill touch-manipulation"
                >
                  {tag}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {showArchived && (
        <section className="space-y-2 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)]/70 p-3" aria-label="已归档灵感">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-[var(--farm-ink)]">已归档</p>
            <span className="font-mono text-[10px] text-[var(--farm-muted)]">{archivedItems.length} 条</span>
          </div>
          {archivedLoading ? (
            <p className="py-2 text-xs text-[var(--farm-muted)]">正在加载已归档...</p>
          ) : archivedItems.length === 0 ? (
            <p className="py-2 text-xs text-[var(--farm-muted)]">暂无已归档灵感</p>
          ) : (
            <ul className="space-y-1.5">
              {archivedItems.map((item) => (
                <li key={item.path} className="flex items-center justify-between gap-2 rounded-xl bg-[var(--farm-paper-raised)] px-3 py-2">
                  <span className="min-w-0 truncate text-xs text-[var(--farm-ink)]">{item.title}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleRestoreArchived(item)}
                      disabled={actionLoading !== null || verifyingId !== null || pendingForItem(item.id)}
                      className="text-xs font-semibold text-[var(--farm-green)] disabled:opacity-50"
                    >
                      恢复
                    </button>
                    <button
                      type="button"
                      onClick={() => setPermanentDeleteFor(item)}
                      disabled={actionLoading !== null || verifyingId !== null || pendingForItem(item.id)}
                      className="text-xs text-[var(--farm-danger)] disabled:opacity-50"
                    >
                      永久删除…
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {permanentDeleteFor && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="确认永久删除"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-5 shadow-xl">
            <p className="text-sm font-semibold text-[var(--farm-ink)]">
              确认永久删除「{permanentDeleteFor.title}」？
            </p>
            <p className="mt-2 text-xs text-[var(--farm-muted)]">
              永久删除不可撤销；如需恢复，只能通过 Git 历史的新提交恢复。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPermanentDeleteFor(null)}
                disabled={
                  actionLoading !== null ||
                  verifyingId !== null ||
                  pendingForItem(permanentDeleteFor.id)
                }
                className="min-h-10 rounded-lg px-3 text-xs text-[var(--farm-muted)] hover:bg-[var(--farm-paper-deep)] disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void execPermanentDelete(permanentDeleteFor)}
                disabled={
                  actionLoading !== null ||
                  verifyingId !== null ||
                  pendingForItem(permanentDeleteFor.id)
                }
                className="min-h-10 rounded-lg bg-[var(--farm-danger)] px-4 text-xs font-semibold text-[var(--farm-paper-raised)] disabled:opacity-50"
              >
                确认永久删除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Timeline */}
      <section className="space-y-3">
        {loading ? (
          <p className="py-12 text-center text-sm text-[var(--farm-muted)]">
            正在翻找灵感种子...
          </p>
        ) : filteredItems.length === 0 ? (
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="py-12 text-center text-sm text-[var(--farm-muted)]"
          >
            {items.length === 0 ? "种子库还是空的，种下第一个念头吧。" : "没有匹配的灵感"}
          </motion.p>
        ) : filteredItems.length <= 30 ? (
          <AnimatePresence initial={false}>
            {filteredItems.map((item) => (
              <motion.div
                key={item.sha}
                layout
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, x: -12, scale: 0.98 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                className="mb-4"
              >
                <InspirationCard
                  item={item}
                  onComplete={handleComplete}
                  onArchive={handleArchive}
                  onRequestPermanentDelete={setPermanentDeleteFor}
                  onPush={handlePushToDaily}
                  onAppend={handleAppend}
                  onAppendToggle={handleAppendToggle}
                  onAppendTextChange={(text) => handleAppendTextChange(item.id, text)}
                  disabled={
                    actionLoading === item.sha ||
                    pushingId === item.id ||
                    verifyingId !== null ||
                    pendingForItem(item.id)
                  }
                  pushing={pushingId === item.id}
                  appending={appendingId === item.id}
                  appendText={appendDrafts[item.id] ?? ""}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        ) : (
          <VirtualizedList
            items={filteredItems}
            estimateSize={280}
            overscan={5}
            className="max-h-[min(72vh,760px)] pr-1"
            getItemKey={(item) => item.sha}
            renderItem={(item) => (
              <div className="mb-4">
                <InspirationCard
                  item={item}
                  onComplete={handleComplete}
                  onArchive={handleArchive}
                  onRequestPermanentDelete={setPermanentDeleteFor}
                  onPush={handlePushToDaily}
                  onAppend={handleAppend}
                  onAppendToggle={handleAppendToggle}
                  onAppendTextChange={(text) => handleAppendTextChange(item.id, text)}
                  disabled={
                    actionLoading === item.sha ||
                    pushingId === item.id ||
                    verifyingId !== null ||
                    pendingForItem(item.id)
                  }
                  pushing={pushingId === item.id}
                  appending={appendingId === item.id}
                  appendText={appendDrafts[item.id] ?? ""}
                />
              </div>
            )}
          />
        )}
      </section>
    </div>
  );
}

// ── Single Card ────────────────────────────────────────
function InspirationCard({
  item,
  onComplete,
  onArchive,
  onRequestPermanentDelete,
  onPush,
  onAppend,
  onAppendToggle,
  onAppendTextChange,
  disabled,
  pushing,
  appending,
  appendText,
}: {
  item: Inspiration;
  onComplete: (item: Inspiration) => void;
  onArchive: (item: Inspiration) => void;
  onRequestPermanentDelete: (item: Inspiration) => void;
  onPush: (item: Inspiration) => void;
  onAppend: (item: Inspiration) => void;
  onAppendToggle: (item: Inspiration | null) => void;
  onAppendTextChange: (text: string) => void;
  disabled: boolean;
  pushing: boolean;
  appending: boolean;
  appendText: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [patchesExpanded, setPatchesExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const actionsDisabled = disabled || Boolean(item.parseError);
  const survival = getSurvivalLabel(item.createdAt);
  const survivalColor = getSurvivalColor(item.createdAt);

  // Priority → left border class
  const priorityBorder: Record<string, string> = {
    p0: "farm-seed-p0",
    p1: "farm-seed-p1",
    p2: "farm-seed-p2",
    p3: "farm-seed-p3",
  };
  const borderColor = priorityBorder[item.priority] || priorityBorder.p2;

  function handleAppendKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onAppend(item);
    }
  }

  return (
    <Card
      className={`farm-panel farm-seed-card group transition-transform duration-200 hover:-translate-y-0.5 ${borderColor}`}
    >
      <CardContent className="space-y-3 px-5 pb-3 pt-5">
        {/* Title */}
        <div className="flex items-start justify-between gap-3">
          <p className="farm-display text-base font-semibold leading-snug text-[var(--farm-ink)]">
            {item.title}
          </p>
          <span className="farm-priority-badge" data-priority={item.priority || "p2"}>
            {item.priority?.toUpperCase() || "P2"}
          </span>
        </div>

        {item.parseError && (
          <p className="farm-alert-error px-3 py-2 text-xs" role="alert">
            加载失败：该文件暂时无法读取，相关操作已禁用。
          </p>
        )}

        {/* Content preview with expand/collapse */}
        {item.content && (
          <div>
            <div className={`${PROSE_CN} ${expanded ? "" : "line-clamp-2"}`}>
              <MarkdownRenderer content={item.content} />
            </div>
            {/* Only show toggle if content is likely clipped */}
            {item.content.length > 80 && (
              <button
                onClick={() => setExpanded((v) => !v)}
                className="-mx-1 mt-0.5 flex min-h-[32px] touch-manipulation items-center gap-0.5 px-1 text-[11px] text-[var(--farm-muted)] transition-colors hover:text-[var(--farm-ink)]"
              >
                {expanded ? (
                  <><ChevronUp className="w-3 h-3" />收起</>
                ) : (
                  <><ChevronDown className="w-3 h-3" />展开</>
                )}
              </button>
            )}
          </div>
        )}

        {/* Tags */}
        {item.tags && item.tags.filter(Boolean).length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {item.tags.filter(Boolean).map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-[var(--farm-green-soft)]/70 px-2 py-0.5 text-xs text-[var(--farm-green)]"
              >
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* Patches timeline — collapsible */}
        {item.patches && item.patches.length > 0 && (
          <div>
            <div className="my-2 border-t border-[var(--farm-line)]/70" />
            <button
              onClick={() => setPatchesExpanded((v) => !v)}
              className="flex min-h-[28px] touch-manipulation items-center gap-1 text-[11px] text-[var(--farm-muted)] transition-colors hover:text-[var(--farm-ink)]"
            >
              {patchesExpanded
                ? <><ChevronUp className="w-3 h-3" />{item.patches.length}条更新</>
                : <><ChevronDown className="w-3 h-3" />{item.patches.length}条更新</>}
            </button>
            <AnimatePresence>
              {patchesExpanded && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.18, ease: "easeInOut" }}
                  style={{ overflow: "hidden" }}
                  className="space-y-2 pt-1"
                >
                  {item.patches.map((patch, idx) => (
                    <div
                      key={idx}
                      className="space-y-0.5 border-l-2 border-[var(--farm-line)] pl-2.5"
                    >
                      <span className="font-mono text-[11px] text-[var(--farm-muted)]">
                        {patch.time}
                      </span>
                      <div className={PATCH_PROSE_CN}>
                        <MarkdownRenderer content={patch.content} />
                      </div>
                    </div>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {/* Append patch textarea — animated expand */}
        <AnimatePresence>
          {appending && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: "easeInOut" }}
              style={{ overflow: "hidden" }}
              className="space-y-2 pt-0.5"
            >
              <textarea
                autoFocus
                placeholder="补充一下这个想法..."
                value={appendText}
                onChange={(e) => onAppendTextChange(e.target.value)}
                onKeyDown={handleAppendKeyDown}
                disabled={actionsDisabled}
                rows={2}
                className="farm-input w-full resize-none rounded-xl border px-3 py-2 text-sm placeholder:text-[var(--farm-muted)] disabled:opacity-50"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={() => onAppendToggle(null)}
                  disabled={actionsDisabled}
                  className="min-h-[44px] min-w-[44px] touch-manipulation rounded-lg px-3 py-1.5 text-xs text-[var(--farm-muted)] transition-colors hover:bg-[var(--farm-paper-deep)] hover:text-[var(--farm-ink)]"
                >
                  取消
                </button>
                <button
                  onClick={() => onAppend(item)}
                  disabled={actionsDisabled || !appendText.trim()}
                  className="farm-primary-button min-h-[44px] min-w-[44px] touch-manipulation px-3 py-1.5 text-xs transition-colors disabled:opacity-40"
                >
                  {disabled ? "追加中..." : "发送"}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Footer: survival time + actions */}
        <div className="flex items-center justify-between border-t border-[var(--farm-line)]/70 pt-2">
          <div className="flex items-center gap-2">
            <span className={`text-xs ${survivalColor}`}>{survival}</span>
          </div>

          <div className="flex items-center gap-1">
            {/* Push to daily */}
            <button
              onClick={() => onPush(item)}
              disabled={actionsDisabled || pushing}
              className={`flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg transition-all md:opacity-0 md:group-hover:opacity-100 touch-manipulation ${
                pushing
                  ? "cursor-not-allowed bg-[var(--farm-paper-deep)] text-[var(--farm-muted)]"
                  : "text-[var(--farm-muted)] hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)] active:bg-[var(--farm-green-soft)]"
              }`}
              title="推送到今日"
            >
              {pushing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
            </button>

            {/* Append patch */}
            <button
              onClick={() =>
                appending ? onAppendToggle(null) : onAppendToggle(item)
              }
              disabled={actionsDisabled}
              className="flex min-h-[44px] min-w-[44px] touch-manipulation items-center justify-center rounded-lg text-[var(--farm-muted)] transition-all hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)] active:bg-[var(--farm-green-soft)] disabled:opacity-30 md:opacity-0 md:group-hover:opacity-100"
              title="追加记录"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>

            {/* Complete */}
            <button
              onClick={() => onComplete(item)}
              disabled={actionsDisabled}
              className="flex min-h-[44px] min-w-[44px] touch-manipulation items-center justify-center rounded-lg text-[var(--farm-muted)] transition-all hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)] active:bg-[var(--farm-green-soft)] disabled:opacity-30 md:opacity-0 md:group-hover:opacity-100"
              title="完成"
            >
              <Check className="w-5 h-5" />
            </button>

            {/* Overflow menu — delete lives here */}
            <div className="relative">
              <button
                onClick={() => setMenuOpen((v) => !v)}
                disabled={actionsDisabled}
                className="flex min-h-[44px] min-w-[44px] touch-manipulation items-center justify-center rounded-lg text-[var(--farm-muted)] transition-all hover:bg-[var(--farm-paper-deep)] hover:text-[var(--farm-ink)] disabled:opacity-30 md:opacity-0 md:group-hover:opacity-100"
                title="更多操作"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
              <AnimatePresence>
                {menuOpen && (
                  <>
                    {/* Click-outside backdrop */}
                    <div
                      className="fixed inset-0 z-10"
                      onClick={() => setMenuOpen(false)}
                    />
                    <motion.div
                      initial={{ opacity: 0, scale: 0.92, y: -4 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.92, y: -4 }}
                      transition={{ duration: 0.12 }}
                      role="menu"
                      className="absolute bottom-full right-0 z-20 mb-1 min-w-[110px] rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper)] py-1 shadow-lg"
                    >
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          window.dispatchEvent(
                            new CustomEvent("insight:induct", {
                              detail: { statement: item.content ?? "", origin: null },
                            })
                          );
                        }}
                        disabled={actionsDisabled}
                        className="flex w-full touch-manipulation items-center gap-2 px-3 py-2 text-sm text-[var(--farm-ink)] transition-colors hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)]"
                      >
                        <Lightbulb className="w-4 h-4" />
                        转洞察
                      </button>
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onArchive(item);
                        }}
                        disabled={actionsDisabled}
                        className="flex w-full touch-manipulation items-center gap-2 px-3 py-2 text-sm text-[var(--farm-ink)] transition-colors hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)]"
                      >
                        <Check className="w-4 h-4" />
                        归档
                      </button>
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onRequestPermanentDelete(item);
                        }}
                        disabled={actionsDisabled}
                        className="flex w-full touch-manipulation items-center gap-2 px-3 py-2 text-sm text-[var(--farm-danger)] transition-colors hover:bg-[var(--farm-danger-bg)]"
                      >
                        <Trash2 className="w-4 h-4" />
                        永久删除…
                      </button>
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
