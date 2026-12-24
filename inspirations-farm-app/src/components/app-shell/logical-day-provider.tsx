"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { getLogicalBeijingDateString } from "@/lib/beijing-time";
import { getNextLogicalDayBoundary, isLogicalDateString } from "@/lib/logical-day";

interface LogicalDayValue {
  currentLogicalDate: string;
  viewDate: string;
  newDayAvailable: boolean;
  switchToCurrentDate: () => void;
  switchToDate: (date: string) => void;
}

const LogicalDayContext = createContext<LogicalDayValue | null>(null);

export function useLogicalDay(): LogicalDayValue {
  const value = useContext(LogicalDayContext);
  if (!value) throw new Error("useLogicalDay must be used within LogicalDayProvider");
  return value;
}

export function LogicalDayProvider({
  initialDate,
  children,
}: {
  initialDate: string;
  children: React.ReactNode;
}) {
  const [viewDate, setViewDate] = useState(initialDate);
  const [currentLogicalDate, setCurrentLogicalDate] = useState(initialDate);

  const refresh = useCallback(() => {
    setCurrentLogicalDate(getLogicalBeijingDateString());
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const syncTimer = setTimeout(refresh, 0);
    const schedule = () => {
      const now = new Date();
      const delay = Math.max(1000, getNextLogicalDayBoundary(now).getTime() - now.getTime() + 50);
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, delay);
    };
    schedule();
    window.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      if (timer) clearTimeout(timer);
      if (syncTimer) clearTimeout(syncTimer);
      window.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  const switchToDate = useCallback((nextDate: string) => {
    if (isLogicalDateString(nextDate)) setViewDate(nextDate);
  }, []);

  const value = useMemo<LogicalDayValue>(
    () => ({
      currentLogicalDate,
      viewDate,
      newDayAvailable: currentLogicalDate > viewDate,
      switchToCurrentDate: () => switchToDate(currentLogicalDate),
      switchToDate,
    }),
    [currentLogicalDate, switchToDate, viewDate]
  );

  return <LogicalDayContext.Provider value={value}>{children}</LogicalDayContext.Provider>;
}

export function LogicalDayNotice() {
  const { newDayAvailable, currentLogicalDate, switchToCurrentDate } = useLogicalDay();
  if (!newDayAvailable) return null;
  return (
    <div
      role="status"
      className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--farm-line)] bg-[var(--farm-green-soft)] px-4 py-3 text-sm text-[var(--farm-ink)]"
    >
      <span>新的一天已开始（{currentLogicalDate}）</span>
      <button
        type="button"
        onClick={switchToCurrentDate}
        className="shrink-0 rounded-lg bg-[var(--farm-green)] px-3 py-1.5 text-xs font-semibold text-[var(--farm-paper-raised)]"
      >
        切换到 {currentLogicalDate}
      </button>
    </div>
  );
}
