"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { createRequestGate } from "@/lib/request-generation";
import { readCoreToday } from "@/lib/core-client";
import type { TodayExtras } from "@/lib/today-contract";

export type TodayExtrasState =
  | { status: "disabled" }
  | { status: "loading" }
  | { status: "ready"; data: TodayExtras }
  | { status: "partial"; data: TodayExtras }
  | { status: "empty"; data: TodayExtras }
  | { status: "unavailable" };

export function useTodayExtras(enabled: boolean, viewDate: string, refreshKey = 0): TodayExtrasState {
  const [state, setState] = useState<TodayExtrasState>(() =>
    enabled ? { status: "loading" } : { status: "disabled" }
  );
  const gateRef = useRef(createRequestGate());
  const lastDateRef = useRef(viewDate);

  useEffect(() => {
    if (!enabled) {
      gateRef.current.cancel();
      return;
    }
    const token = gateRef.current.begin();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    lastDateRef.current = viewDate;

    void (async () => {
      try {
        const value = await readCoreToday(viewDate, {
          signal: controller.signal,
          request: (target, signal) =>
            apiFetch(`/api/today/extras?date=${encodeURIComponent(target)}`, {
              signal,
              retryOnNetworkError: false,
            }),
        });
        if (!gateRef.current.isLatest(token)) return;
        if (value.date !== viewDate) return;
        if (value.coverage === "partial") {
          setState({ status: "partial", data: value });
        } else if (value.slots.length === 0) {
          setState({ status: "empty", data: value });
        } else {
          setState({ status: "ready", data: value });
        }
      } catch {
        if (!gateRef.current.isLatest(token)) return;
        setState({ status: "unavailable" });
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, viewDate, refreshKey]);

  if (!enabled) return { status: "disabled" };
  return state;
}
