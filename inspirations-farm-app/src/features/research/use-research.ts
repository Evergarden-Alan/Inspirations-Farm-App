"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ResearchRequestError,
  readResearchDetail,
  readResearchPage,
} from "@/lib/research-client";
import type { ResearchDetail, ResearchPage, ResearchPageItem } from "@/lib/research-contract";
import { researchDetailUrl, researchPageUrl, type ResearchQuery } from "./query";

type Status = "idle" | "loading" | "ready" | "failed";

function fetchOpts(signal: AbortSignal) {
  return {
    request: (url: string, init?: RequestInit) => fetch(url, { ...init, credentials: "same-origin" as RequestCredentials }),
    signal,
    budgetMs: 2500,
  };
}

export function useResearchList(enabled: boolean, query: ResearchQuery) {
  const [page, setPage] = useState<ResearchPage | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const pageRef = useRef<ResearchPage | null>(null);
  const fetchRef = useRef<((target: ResearchQuery, mode: "replace" | "append", cursor?: string | null) => Promise<void>) | null>(null);
  const queryRef = useRef(query);
  useEffect(() => {
    queryRef.current = query;
  }, [query]);

  const fetchPage = useCallback(async (target: ResearchQuery, mode: "replace" | "append", cursor?: string | null) => {
    if (!enabled) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    if (mode === "replace") {
      if (pageRef.current) setRefreshing(true);
      else setStatus("loading");
    }
    setError(null);
    try {
      const result = await readResearchPage(researchPageUrl(target, mode === "append" ? cursor ?? null : null), fetchOpts(controller.signal));
      if (generation !== generationRef.current) return;
      if (mode === "append" && pageRef.current) {
        if (pageRef.current.snapshot !== result.snapshot) {
          setStale(true);
          setError("内容已更新，已重新读取第一页");
          setStatus("ready");
          setTimeout(() => { void fetchRef.current?.(target, "replace"); }, 0);
          return;
        }
        const seen = new Set(pageRef.current.items.map((i) => `${i.wid}:${i.vid}`));
        const merged = { ...result, items: [...pageRef.current.items, ...result.items.filter((i) => !seen.has(`${i.wid}:${i.vid}`))] };
        pageRef.current = merged;
        setPage(merged);
      } else {
        pageRef.current = result;
        setPage(result);
      }
      setStale(false);
      setStatus("ready");
    } catch (err) {
      if (generation !== generationRef.current) return;
      const code = err instanceof ResearchRequestError ? err.code : "RESEARCH_UNAVAILABLE";
      if (code === "SNAPSHOT_CHANGED") {
        setError("内容已更新，已重新读取");
        setTimeout(() => { void fetchRef.current?.(target, "replace"); }, 0);
        return;
      }
      if (pageRef.current) {
        setStale(true);
        setStatus("ready");
        setError(code === "INVALID_INPUT" ? "查询条件无效" : "暂时无法读取科研材料，保留上次内容");
      } else {
        setStatus("failed");
        setError("暂时无法读取科研材料，请稍后重试");
      }
    } finally {
      if (generation === generationRef.current) setRefreshing(false);
    }
  }, [enabled]);

  useEffect(() => {
    fetchRef.current = fetchPage;
  }, [fetchPage]);

  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => { void fetchPage(query, "replace"); }, 0);
    return () => {
      clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [enabled, fetchPage, query]);

  const reload = useCallback(() => {
    void fetchPage(queryRef.current, "replace");
  }, [fetchPage]);

  const loadMore = useCallback(() => {
    if (!pageRef.current?.next || refreshing) return;
    void fetchPage(queryRef.current, "append", pageRef.current.next);
  }, [fetchPage, refreshing]);

  const applyItem = useCallback((patch: Partial<ResearchPageItem> & { wid: string; vid: string }) => {
    if (!pageRef.current) return;
    const items = pageRef.current.items.map((item) =>
      item.wid === patch.wid && item.vid === patch.vid ? { ...item, ...patch } : item);
    const next = { ...pageRef.current, items };
    pageRef.current = next;
    setPage(next);
  }, []);

  return { page, status, error, stale, refreshing, reload, loadMore, applyItem, setPage };
}

export function useResearchDetail(
  enabled: boolean,
  wid: string | null,
  vid: string | null,
  snapshot: string | null,
  onSnapshotChanged: () => void,
) {
  const [detail, setDetail] = useState<ResearchDetail | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const detailRef = useRef<ResearchDetail | null>(null);
  const onStaleRef = useRef(onSnapshotChanged);
  useEffect(() => {
    onStaleRef.current = onSnapshotChanged;
  }, [onSnapshotChanged]);
  const requestRef = useRef({ wid, vid });
  const loadRef = useRef<((wid: string, vid: string | null, snap: string | null, keep: boolean) => Promise<void>) | null>(null);

  const load = useCallback(async (targetWid: string, targetVid: string | null, snap: string | null, keep: boolean) => {
    if (!enabled || !targetWid) {
      detailRef.current = null;
      setDetail(null);
      setStatus("idle");
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    requestRef.current = { wid: targetWid, vid: targetVid };
    if (!keep) setStatus("loading");
    setErrorCode(null);
    try {
      const result = await readResearchDetail(researchDetailUrl(targetWid, { vid: targetVid, snapshot: snap }), fetchOpts(controller.signal));
      if (generation !== generationRef.current) return;
      if (requestRef.current.wid !== targetWid || requestRef.current.vid !== targetVid) return;
      if (result.work.wid !== targetWid) return;
      if (targetVid && result.current.vid !== targetVid) return;
      detailRef.current = result;
      setDetail(result);
      setStatus("ready");
    } catch (err) {
      if (generation !== generationRef.current) return;
      const code = err instanceof ResearchRequestError ? err.code : "RESEARCH_UNAVAILABLE";
      if (code === "SNAPSHOT_CHANGED") {
        setErrorCode("SNAPSHOT_CHANGED");
        onStaleRef.current();
        setTimeout(() => { void loadRef.current?.(targetWid, targetVid, null, true); }, 0);
        return;
      }
      if (!keep || detailRef.current?.work.wid !== targetWid) {
        detailRef.current = null;
        setDetail(null);
      }
      setStatus("failed");
      setErrorCode(code === "NOT_FOUND" ? "NOT_FOUND" : code);
    }
  }, [enabled]);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => { void load(wid ?? "", vid, snapshot, false); }, 0);
    return () => {
      clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [enabled, wid, vid, snapshot, load]);

  const refresh = useCallback((nextSnap?: string | null) => {
    const target = requestRef.current;
    if (!target.wid) return;
    void load(target.wid, target.vid, nextSnap ?? null, true);
  }, [load]);

  const clear = useCallback(() => {
    generationRef.current++;
    controllerRef.current?.abort();
    detailRef.current = null;
    setDetail(null);
    setStatus("idle");
  }, []);

  return { detail, status, errorCode, refresh, clear, setDetail };
}
