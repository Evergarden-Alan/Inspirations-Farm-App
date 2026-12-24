"use client";

import { useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import type { TodayExtras } from "@/lib/today-contract";
import type { TodayExtrasState } from "@/features/daily/use-today-extras";
import { selectAgenda } from "@/features/daily/agenda-action";
import { ScheduleEditor } from "@/features/daily/schedule-editor";

function localLabel(iso: string, targetDate: string): string {
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 16);
  if (date === targetDate) return time;
  return `次日 ${time}`;
}

export function FixedAgenda({
  state,
  viewDate,
  nowMs,
}: {
  state: TodayExtrasState;
  viewDate: string;
  nowMs: number;
}) {
  const slots = useMemo(
    () =>
      state.status === "ready" || state.status === "partial" || state.status === "empty"
        ? state.data.slots
        : [],
    [state]
  );
  const [showPast, setShowPast] = useState(false);

  const { current, past, future } = useMemo(() => {
    const cur = [];
    const done = [];
    const upcoming = [];
    for (const slot of slots) {
      const start = Date.parse(slot.startsAt);
      const end = slot.endsAt ? Date.parse(slot.endsAt) : null;
      if (start <= nowMs && nowMs < (end ?? start + 60_000)) cur.push(slot);
      else if ((end ?? start + 60_000) <= nowMs) done.push(slot);
      else upcoming.push(slot);
    }
    return { current: cur, past: done, future: upcoming };
  }, [nowMs, slots]);

  const selection = useMemo(
    () =>
      selectAgenda(
        nowMs,
        slots.map((slot) => ({
          key: `${slot.ruleId}:${slot.slotId}:${slot.localStartDate}`,
          start: Date.parse(slot.startsAt),
          end: slot.endsAt ? Date.parse(slot.endsAt) : null,
        }))
      ),
    [nowMs, slots]
  );

  if (state.status === "disabled") return null;

  if (state.status === "loading") {
    return (
      <Card className="farm-panel">
        <CardContent className="p-4 text-sm text-[var(--farm-muted)]">正在读取固定安排…</CardContent>
      </Card>
    );
  }

  if (state.status === "unavailable") {
    return (
      <Card className="farm-panel">
        <CardContent className="p-4 text-sm text-[var(--farm-muted)]">
          固定安排暂不可用，不会影响今天的任务与日记。
        </CardContent>
      </Card>
    );
  }

  if (state.status === "empty") {
    return (
      <Card className="farm-panel">
        <CardContent className="space-y-2 p-4 text-sm text-[var(--farm-muted)]">
          <p>今天没有固定安排</p>
          <ScheduleEditor extras={state} />
        </CardContent>
      </Card>
    );
  }

  if (state.status === "partial" && slots.length === 0) {
    return (
      <Card className="farm-panel">
        <CardContent className="space-y-2 p-4 text-sm text-[var(--farm-muted)]">
          <p>固定安排暂不可用（资料不完整）</p>
          <ScheduleEditor extras={state} />
        </CardContent>
      </Card>
    );
  }

  const renderRow = (slot: TodayExtras["slots"][number]) => (
    <li key={`${slot.ruleId}:${slot.localStartDate}:${slot.slotId}`} className="flex items-baseline gap-3 py-1.5 text-sm">
      <span className="w-20 shrink-0 font-mono text-xs text-[var(--farm-muted)]">
        {localLabel(slot.startsAt, viewDate)}
        {slot.endsAt ? `–${localLabel(slot.endsAt, viewDate)}` : ""}
      </span>
      <span
        className={
          current.some((c) => c.ruleId === slot.ruleId && c.slotId === slot.slotId && c.localStartDate === slot.localStartDate)
            ? "font-semibold text-[var(--farm-green)]"
            : "text-[var(--farm-ink)]"
        }
      >
        {slot.title}
      </span>
    </li>
  );

  return (
    <Card className="farm-panel" data-agenda-status={state.status}>
      <CardContent className="space-y-2 p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="farm-display text-lg font-semibold text-[var(--farm-ink)]">固定安排</h2>
          <ScheduleEditor extras={state} />
          {selection?.kind === "upcoming" && (
            <span className="text-xs text-[var(--farm-muted)]">{selection.minutes} 分钟后</span>
          )}
          {selection?.kind === "overlap" && (
            <span className="text-xs text-[var(--farm-warning)]">时间有重叠</span>
          )}
        </div>
        {state.status === "partial" && (
          <p className="text-xs text-[var(--farm-muted)]">固定安排未加载完整，以下仅为已确认内容。</p>
        )}
        {current.length === 0 && future.length === 0 && past.length === 0 && (
          <p className="text-sm text-[var(--farm-muted)]">今天没有固定安排</p>
        )}
        <ul aria-label="固定安排列表">
          {[...current, ...future].map(renderRow)}
        </ul>
        {past.length > 0 && (
          <details
            open={showPast}
            onToggle={(event) => setShowPast((event.currentTarget as HTMLDetailsElement).open)}
          >
            <summary className="cursor-pointer text-xs text-[var(--farm-muted)]">已过 · {past.length}</summary>
            <ul className="mt-1 opacity-70">{past.map(renderRow)}</ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
