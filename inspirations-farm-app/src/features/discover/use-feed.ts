"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  FeedRequestError,
  postFeedCommand,
  readFeedDetail,
  readFeedPage,
} from "@/lib/feed-client";
import type { FeedDetail, FeedPage, FeedReceipt } from "@/lib/feed-contract";
import { createOperationId } from "@/lib/operation-id";

export interface FeedQueryState {
  view: "brief" | "all" | "today" | "saved" | "later";
  group: string | null;
  intent: string | null;
  sort: "recent" | "deadline";
  q: string;
  city: string;
  unknownCity: boolean;
  due: string | null;
}

export const EMPTY_QUERY: FeedQueryState = {
  view: "brief", group: null, intent: null, sort: "recent",
  q: "", city: "", unknownCity: false, due: null,
};

export function buildPageUrl(query: FeedQueryState, cursor: string | null): string {
  const params = new URLSearchParams();
  params.set("view", query.view);
  if (query.view === "brief" && query.group) params.set("group", query.group);
  if (query.view !== "brief" && query.sort) params.set("sort", query.sort);
  if (query.intent) params.set("intent", query.intent);
  if (query.q.trim()) params.set("q", query.q.trim());
  if (query.unknownCity) params.set("unknownCity", "1");
  else if (query.city.trim()) params.set("city", query.city.trim());
  if (query.due) params.set("due", query.due);
  if (cursor) params.set("cursor", cursor);
  return `/api/feed?${params.toString()}`;
}

export function applyQueryPatch(current: FeedQueryState, patch: Partial<FeedQueryState>): FeedQueryState {
  const next = { ...current, ...patch };
  if (patch.view && patch.view !== "brief") next.group = null;
  if (next.view === "brief" && next.sort !== "recent") next.sort = "recent";
  if (patch.q !== undefined) next.q = patch.q.slice(0, 64);
  if (patch.city !== undefined) next.city = patch.city.slice(0, 40);
  if (patch.unknownCity === true) next.city = "";
  else if (patch.city !== undefined && next.city.trim()) next.unknownCity = false;
  else if (next.unknownCity) next.city = "";
  if (next.intent === "not_now" && next.view === "brief") next.view = "all";
  return next;
}

export function queryKey(query: FeedQueryState): string {
  return buildPageUrl(query, null);
}

export function useFeed(enabled: boolean) {
  const [query, setQueryState] = useState<FeedQueryState>(EMPTY_QUERY);
  const [page, setPage] = useState<FeedPage | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const pageRef = useRef<FeedPage | null>(null);
  const queryRef = useRef(query);
  useEffect(() => {
    queryRef.current = query;
  }, [query]);

  const setPageRef = useCallback((value: FeedPage | null) => {
    pageRef.current = value;
    setPage(value);
  }, []);

  const fetchPageRef = useRef<((targetQuery: FeedQueryState, mode: "replace" | "append", cursorOverride?: string | null) => Promise<void>) | null>(null);
  const fetchPage = useCallback(async (targetQuery: FeedQueryState, mode: "replace" | "append", cursorOverride?: string | null) => {
    if (!enabled) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    const cursor = mode === "append" ? cursorOverride ?? null : null;
    if (mode === "replace") {
      if (pageRef.current) setRefreshing(true);
      else setStatus("loading");
    }
    setError(null);
    try {
      const url = buildPageUrl(targetQuery, cursor);
      const result = await readFeedPage(url, {
        request: (u, init) => fetch(u, { ...init, credentials: "same-origin" }),
        signal: controller.signal,
      });
      if (generation !== generationRef.current) return;
      if (mode === "append" && pageRef.current) {
        if (pageRef.current.snapshot !== result.snapshot) {
          setError("列表已更新，正在重新载入");
          setStatus("ready");
          setStale(true);
          setTimeout(() => {
            void fetchPageRef.current?.(targetQuery, "replace");
          }, 0);
          return;
        }
        const known = new Set(pageRef.current.items.map((item) => item.itemId));
        const appended = result.items.filter((item) => !known.has(item.itemId));
        const merged = { ...result, items: [...pageRef.current.items, ...appended] };
        setPageRef(merged);
      } else {
        setPageRef(result);
      }
      setStatus("ready");
      setStale(false);
      setLastSuccessAt(new Date().toISOString());
    } catch (err) {
      if (generation !== generationRef.current) return;
      const code = err instanceof FeedRequestError ? err.code : "FEED_UNAVAILABLE";
      if (code === "SNAPSHOT_CHANGED") {
        setStatus("ready");
        setError("内容已更新，请重新读取");
        setTimeout(() => {
          void fetchPageRef.current?.(targetQuery, "replace");
        }, 0);
      } else if (pageRef.current) {
        setStatus("ready");
        setStale(true);
        setError(code === "INVALID_INPUT" ? "筛选条件无效，请重新设置" : "暂时无法读取探索内容，请稍后重试");
      } else {
        setStatus("failed");
        setError(code === "FEED_UNAVAILABLE" ? "暂时无法读取探索内容，请稍后重试" : "读取失败");
      }
    } finally {
      if (generation === generationRef.current) setRefreshing(false);
    }
  }, [enabled, setPageRef]);
  useEffect(() => {
    fetchPageRef.current = fetchPage;
  }, [fetchPage]);

  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => {
      void fetchPage(query, "replace");
    }, query.q ? 250 : 0);
    return () => {
      clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [enabled, fetchPage, query]);

  const setQuery = useCallback((patch: Partial<FeedQueryState>) => {
    setQueryState((current) => applyQueryPatch(current, patch));
  }, []);

  const loadMore = useCallback(() => {
    const current = pageRef.current;
    if (!current?.next || refreshing) return;
    void fetchPage(queryRef.current, "append", current.next);
  }, [fetchPage, refreshing]);

  const reload = useCallback(() => {
    void fetchPage(queryRef.current, "replace");
  }, [fetchPage]);

  return {
    query, setQuery, page, status, error, refreshing, stale, lastSuccessAt,
    loadMore, reload, setPage: setPageRef,
  };
}

export function useFeedDetail(enabled: boolean, itemId: string | null, snapshot: string | null) {
  const [detail, setDetail] = useState<FeedDetail | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const snapshotRef = useRef(snapshot);
  const detailRef = useRef<FeedDetail | null>(null);
  const loadRef = useRef<((targetId: string, keepCurrent?: boolean, useSnapshot?: boolean) => Promise<void>) | null>(null);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  const load = useCallback(async (targetId: string, keepCurrent = false, useSnapshot = true) => {
    if (!enabled || !targetId) {
      detailRef.current = null;
      setDetail(null);
      setStatus("idle");
      setErrorCode(null);
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    if (!keepCurrent) {
      detailRef.current = null;
      setDetail(null);
    }
    setStatus("loading");
    setErrorCode(null);
    try {
      const params = useSnapshot && snapshotRef.current ? `?snapshot=${encodeURIComponent(snapshotRef.current)}` : "";
      const value = await readFeedDetail(`/api/feed/${encodeURIComponent(targetId)}${params}`, {
        request: (u, init) => fetch(u, { ...init, credentials: "same-origin" }),
        signal: controller.signal,
      });
      if (generation !== generationRef.current) return;
      detailRef.current = value;
      setDetail(value);
      setStatus("ready");
    } catch (err) {
      if (generation !== generationRef.current) return;
      const code = err instanceof FeedRequestError ? err.code : "FEED_UNAVAILABLE";
      if (code === "SNAPSHOT_CHANGED" && useSnapshot) {
        void loadRef.current?.(targetId, keepCurrent, false);
        return;
      }
      detailRef.current = null;
      setDetail(null);
      setStatus("failed");
      setErrorCode(code === "ITEM_NOT_FOUND" ? "NOT_FOUND" : code);
    }
  }, [enabled]);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load(itemId ?? "");
    }, 0);
    return () => {
      clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [itemId, load]);

  const clear = useCallback(() => {
    generationRef.current++;
    controllerRef.current?.abort();
    detailRef.current = null;
    setDetail(null);
    setStatus("idle");
    setErrorCode(null);
  }, []);

  return {
    detail,
    status,
    errorCode,
    reload: () => void load(itemId ?? "", true),
    refresh: () => void load(itemId ?? "", false),
    clear,
  };
}

export type FeedAction = "save" | "read" | "intent" | "position";

export interface FeedCommandInput {
  itemId: string;
  action: FeedAction;
  value: unknown;
  baseRevision: number;
  sourceRevision: number;
  operationId?: string;
}

export interface FeedCommandResult {
  ok: boolean;
  receipt?: FeedReceipt;
  code?: string;
  pending?: boolean;
  operationId?: string;
}

export function feedCommandPath(itemId: string, action: FeedAction): string {
  return action === "position"
    ? `/api/feed/${encodeURIComponent(itemId)}/positions`
    : `/api/feed/${encodeURIComponent(itemId)}/state`;
}

export async function sendFeedCommand(input: FeedCommandInput): Promise<FeedCommandResult> {
  const operationId = input.operationId ?? createOperationId().replace(/-/g, "").slice(0, 48);
  try {
    const result = await postFeedCommand(
      feedCommandPath(input.itemId, input.action),
      {
        operationId,
        baseRevision: input.baseRevision,
        sourceRevision: input.sourceRevision,
        action: input.action,
        value: input.value,
      },
      {
        request: (u, init) => fetch(u, { ...init, credentials: "same-origin" }),
        signal: new AbortController().signal,
        budgetMs: 3000,
      }
    );
    if (result.status === 200 && result.receipt) {
      return { ok: true, receipt: result.receipt };
    }
    return { ok: false, code: result.code ?? "CONFLICT", operationId };
  } catch {
    return { ok: false, pending: true, code: "PENDING", operationId };
  }
}

export async function checkFeedReceipt(
  itemId: string,
  operationId: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; receipt?: FeedReceipt }> {
  try {
    const res = await fetch(`/api/feed/operations/${encodeURIComponent(operationId)}`, {
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as FeedReceipt;
    if (String(data.itemId) !== String(itemId)) return { ok: false };
    return { ok: true, receipt: data };
  } catch {
    return { ok: false };
  }
}

export { postFeedCommand };
