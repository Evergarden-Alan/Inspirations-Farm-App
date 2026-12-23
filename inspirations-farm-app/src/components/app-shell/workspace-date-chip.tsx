"use client";

import { CalendarDays } from "lucide-react";

import { useLogicalDay } from "./logical-day-provider";

export function WorkspaceDateChip() {
  const { viewDate, currentLogicalDate } = useLogicalDay();
  const formattedDate = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
    timeZone: "Asia/Shanghai",
  }).format(new Date(`${viewDate}T12:00:00+08:00`));

  return (
    <div className="farm-date-chip">
      <CalendarDays className="size-4 text-[var(--farm-green)]" strokeWidth={1.8} />
      <div className="farm-date-copy text-right leading-tight">
        <span className="block text-xs font-medium text-[var(--farm-ink)] sm:text-sm">
          {formattedDate}
        </span>
        <span className="hidden font-mono text-[10px] tracking-wider text-[var(--farm-muted)] sm:block">
          {viewDate}
          {viewDate !== currentLogicalDate ? " · 查看中" : ""}
        </span>
      </div>
    </div>
  );
}
