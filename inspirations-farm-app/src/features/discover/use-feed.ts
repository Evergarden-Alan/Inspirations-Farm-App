"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readFeedDetail, readFeedPage, postFeedCommand } from "@/lib/feed-client";
import type { FeedDetail, FeedPage, FeedReceipt } from "@/lib/feed-contract";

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

function buildPageUrl(query: FeedQueryState, cursor: string | null): string {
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

export function useFeed(enabled: boolean) {
  const [query, setQueryState] = useState<FeedQueryState>(EMPTY_QUERY);
  const [page, setPage] = useState<FeedPage | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const pageRef = useRef<FeedPage | null>(null);
  const queryRef = useRef(query);
  useEffect(() => {
    queryRef.current = query;
  }, [query]);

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
          setRefreshing(false);
          setTimeout(() => {
            void fetchPageRef.current?.(targetQuery, "replace");
          }, 0);
          return;
        }
        const merged = { ...result, items: [...pageRef.current.items, ...result.items] };
        pageRef.current = merged;
        setPage(merged);
      } else {
        pageRef.current = result;
        setPage(result);
      }
      setStatus("ready");
      setLastSuccessAt(new Date().toISOString());
    } catch {
      if (generation !== generationRef.current) return;
      setStatus((current) => (current === "ready" ? "ready" : "failed"));
      setError("暂时无法读取探索内容，请稍后重试");
    } finally {
      if (generation === generationRef.current) setRefreshing(false);
    }
  }, [enabled]);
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
    setQueryState((current) => {
      const next = { ...current, ...patch };
      if (patch.view && patch.view !== "brief") next.group = null;
      if (patch.view === "brief" && patch.sort && patch.sort !== "recent") next.sort = "recent";
      if (patch.intent === "not_now" && next.view === "brief") next.view = "all";
      return next;
    });
  }, []);

  const loadMore = useCallback(() => {
    const current = pageRef.current;
    if (!current?.next) return;
    void fetchPage(queryRef.current, "append", current.next);
  }, [fetchPage]);

  const reload = useCallback(() => {
    void fetchPage(queryRef.current, "replace");
  }, [fetchPage]);

  return {
    query, setQuery, page, status, error, refreshing, lastSuccessAt,
    loadMore, reload, setPage,
  };
}

export function useFeedDetail(enabled: boolean, itemId: string | null, snapshot: string | null) {
  const [detail, setDetail] = useState<FeedDetail | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const snapshotRef = useRef(snapshot);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  const load = useCallback(async (targetId: string) => {
    if (!enabled || !targetId) {
      setDetail(null);
      setStatus("idle");
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    setStatus("loading");
    setErrorCode(null);
    try {
      const params = snapshotRef.current ? `?snapshot=${encodeURIComponent(snapshotRef.current)}` : "";
      const value = await readFeedDetail(`/api/feed/${encodeURIComponent(targetId)}${params}`, {
        request: (u, init) => fetch(u, { ...init, credentials: "same-origin" }),
        signal: controller.signal,
      });
      if (generation !== generationRef.current) return;
      setDetail(value);
      setStatus("ready");
    } catch {
      if (generation !== generationRef.current) return;
      setStatus("failed");
      setErrorCode("NOT_FOUND");
    }
  }, [enabled]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load(itemId ?? "");
    }, 0);
    return () => {
      clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [itemId, load]);

  return { detail, status, errorCode, reload: () => void load(itemId ?? ""), setDetail };
}

export async function sendFeedCommand(input: {
  itemId: string;
  action: "save" | "read" | "intent" | "position";
  value: unknown;
  baseRevision: number;
  sourceRevision: number;
}): Promise<{ ok: boolean; receipt?: FeedReceipt; code?: string; pending?: boolean; operationId?: string }> {
  const operationId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 40)
      : `feed${Date.now()}${Math.random().toString(36).slice(2, 12)}`;
  try {
    const res = await postFeedCommand(
      `/api/feed/${encodeURIComponent(input.itemId)}/state`,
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
    const data = await res.json().catch(() => ({}));
    if (res.status === 200) {
      return { ok: true, receipt: data as FeedReceipt };
    }
    if (res.status === 400 || res.status === 404 || res.status === 409) {
      return { ok: false, code: (data as { code?: string }).code ?? "CONFLICT" };
    }
    return { ok: false, pending: true, code: "PENDING", operationId };
  } catch {
    return { ok: false, pending: true, code: "PENDING", operationId };
  }
}

export async function checkFeedReceipt(itemId: string, operationId: string): Promise<{ ok: boolean; receipt?: FeedReceipt }> {
  try {
    const res = await fetch(`/api/feed/operations/${encodeURIComponent(operationId)}`, { cache: "no-store" });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as FeedReceipt;
    if (String(data.itemId) !== String(itemId)) return { ok: false };
    return { ok: true, receipt: data };
  } catch {
    return { ok: false };
  }
}
