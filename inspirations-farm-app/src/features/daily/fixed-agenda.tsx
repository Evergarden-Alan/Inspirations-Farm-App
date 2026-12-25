"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import type { TodayExtras } from "@/lib/today-contract";
import type { TodayExtrasState } from "@/features/daily/use-today-extras";
import { selectAgenda } from "@/features/daily/agenda-action";
import { ScheduleEditor, type ScheduleAccess } from "@/features/daily/schedule-editor";
import {
  postScheduleCommand,
  readScheduleManagement,
  type ScheduleManagement,
} from "@/lib/schedule-client";
import { toast } from "@/components/app-shell/toast";
import { useSchedulePending, useSchedulePendingRegistry } from "./schedule-pending-provider";
import { newScheduleOperationId } from "./schedule-pending";

function localLabel(iso: string, targetDate: string): string {
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 16);
  if (date === targetDate) return time;
  return `次日 ${time}`;
}

const ERROR_LABEL: Record<string, string> = {
  STALE_REVISION: "内容已更新，请重新读取后再操作",
  TARGET_MISSING: "该节点不存在或已取消，请重新读取",
  SLOT_STARTED: "已经开始或结束的节点不能修改或取消",
  FUTURE_VERSION_EXISTS: "该规则已有更晚生效的版本，请先核对再修改",
  AFFECTED_EXCEPTIONS_REQUIRE_CONFIRM: "变更会影响已有的单日例外，请确认后再保存",
  INVALID_COMMAND: "输入不符合要求，请检查后重试",
  RULE_MISMATCH: "规则不匹配，请重新读取",
};

function errorText(code: unknown, fallback: string): string {
  return typeof code === "string" && ERROR_LABEL[code] ? ERROR_LABEL[code] : fallback;
}

export function FixedAgenda({
  state,
  viewDate,
  nowMs,
  access,
  refreshKey = 0,
}: {
  state: TodayExtrasState;
  viewDate: string;
  nowMs: number;
  access: ScheduleAccess;
  refreshKey?: number;
}) {
  const slots = useMemo(
    () =>
      state.status === "ready" || state.status === "partial" || state.status === "empty"
        ? state.data.slots
        : [],
    [state]
  );
  const [showPast, setShowPast] = useState(false);
  const [management, setManagement] = useState<ScheduleManagement | null>(null);
  const [managementError, setManagementError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [overrideFor, setOverrideFor] = useState<TodayExtras["slots"][number] | null>(null);
  const [overrideTitle, setOverrideTitle] = useState("");
  const [overrideStart, setOverrideStart] = useState("");
  const [overrideHasEnd, setOverrideHasEnd] = useState(false);
  const [overrideEnd, setOverrideEnd] = useState("");
  const [overrideNextDay, setOverrideNextDay] = useState(false);
  const registry = useSchedulePendingRegistry();
  const pending = useSchedulePending();
  const ruleBusy = pending.some((record) => record.target.startsWith("rule:"));

  const loadManagement = useCallback(async () => {
    if (!access.read) return;
    setManagementError(null);
    try {
      const data = await readScheduleManagement(viewDate, {
        request: (url, init) => fetch(url, { ...init, credentials: "same-origin" }),
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      setManagement(data);
    } catch {
      setManagement(null);
      setManagementError("暂时无法读取本日变更与规则");
    }
  }, [access.read, viewDate]);

  useEffect(() => {
    if (!access.read) return;
    const timer = setTimeout(() => { void loadManagement(); }, 0);
    return () => clearTimeout(timer);
  }, [access.read, viewDate, refreshKey, loadManagement]);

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
        <CardContent className="space-y-2 p-4 text-sm text-[var(--farm-muted)]">
          <p>固定安排暂不可用，不会影响今天的任务与日记。</p>
          {access.read && (
            <ScheduleEditor extras={state} access={access} onChanged={() => void loadManagement()} />
          )}
        </CardContent>
      </Card>
    );
  }

  async function sendException(
    target: { ruleId: string; slotId: string; localStartDate: string },
    action: "cancel" | "override" | "restore",
    slot?: { title: string; start: string; end: string | null; endDayOffset: 0 | 1 },
  ) {
    const revision = management?.revision;
    if (!revision) {
      setActionError("请重新读取后再操作");
      return;
    }
    const command: Record<string, unknown> = {
      operationId: newScheduleOperationId(),
      baseRevision: revision,
      confirmed: true,
      action,
      ruleId: target.ruleId,
      localStartDate: target.localStartDate,
      slotId: target.slotId,
    };
    if (slot) command.slot = { slotId: target.slotId, ...slot };
    const operationId = String(command.operationId);
    const record = registry.reserve(
      operationId, `rule:${target.ruleId}`, command,
      `/api/schedule-rules/${encodeURIComponent(target.ruleId)}/exceptions`,
    );
    if (!record) {
      setActionError("同一规则有修改待确认，请先核对结果");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const result = await postScheduleCommand(
        `/api/schedule-rules/${encodeURIComponent(target.ruleId)}/exceptions`,
        command,
        {
          request: (url, init) => fetch(url, { ...init, credentials: "same-origin" }),
          signal: new AbortController().signal,
          budgetMs: 3000,
        },
      );
      if (result.status === 200) {
        registry.clear(operationId);
        setOverrideFor(null);
        toast.success(action === "cancel" ? "已取消这一次" : action === "override" ? "已调整这一次" : "已恢复这一次");
        window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
        await loadManagement();
        return;
      }
      if (result.status === 400 || result.status === 409 || (result.status === 503 && result.data.code === "SCHEDULE_WRITE_DISABLED")) {
        registry.clear(operationId);
        setActionError(errorText(result.data.code, "操作未接受"));
        await loadManagement();
        return;
      }
      registry.markPending(operationId);
      setActionError("结果待确认，请在页面顶部核对；不会自动重试");
    } catch {
      registry.markPending(operationId);
      setActionError("结果待确认，请在页面顶部核对；不会自动重试");
    } finally {
      setBusy(false);
    }
  }

  function startOverride(slot: TodayExtras["slots"][number]) {
    setOverrideFor(slot);
    setOverrideTitle(slot.title);
    setOverrideStart(slot.startsAt.slice(11, 16));
    setOverrideHasEnd(slot.endsAt !== null);
    setOverrideEnd(slot.endsAt ? slot.endsAt.slice(11, 16) : "");
    setOverrideNextDay(Boolean(slot.endsAt && slot.endsAt.slice(0, 10) !== slot.startsAt.slice(0, 10)));
    setActionError(null);
  }

  async function submitOverride() {
    if (!overrideFor) return;
    if (!overrideTitle.trim()) {
      setActionError("请填写节点标题");
      return;
    }
    await sendException(
      { ruleId: overrideFor.ruleId, slotId: overrideFor.slotId, localStartDate: overrideFor.localStartDate },
      "override",
      {
        title: overrideTitle.trim(),
        start: overrideStart,
        end: overrideHasEnd && overrideEnd ? overrideEnd : null,
        endDayOffset: overrideHasEnd && overrideNextDay ? 1 : 0,
      },
    );
  }

  const exceptions = management?.exceptions.filter((item) => item.localStartDate === viewDate) ?? [];
  const canModify = access.write && !ruleBusy && !busy;

  const editor = <ScheduleEditor extras={state} access={access} onChanged={() => void loadManagement()} />;

  if (state.status === "empty") {
    return (
      <Card className="farm-panel">
        <CardContent className="space-y-2 p-4 text-sm text-[var(--farm-muted)]">
          <p>今天没有固定安排</p>
          {editor}
          {access.read && (
            <div className="space-y-1 text-xs">
              {managementError && <p className="farm-alert-error px-2 py-1" role="alert">{managementError}</p>}
              {exceptions.length > 0 && (
                <div>
                  <p className="text-[var(--farm-muted)]">本日变更</p>
                  <ul className="mt-1 space-y-1">
                    {exceptions.map((item) => (
                      <li key={`${item.ruleId}:${item.slotId}`} className="flex items-center justify-between gap-2">
                        <span>{item.slotId} · {item.action === "cancel" ? "已取消" : `已调整：${item.title ?? ""}`}</span>
                        {canModify && (
                          <button
                            type="button"
                            onClick={() => void sendException(item, "restore")}
                            className="min-h-9 underline"
                          >
                            恢复这一次
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  if (state.status === "partial" && slots.length === 0) {
    return (
      <Card className="farm-panel">
        <CardContent className="space-y-2 p-4 text-sm text-[var(--farm-muted)]">
          <p>固定安排暂不可用（资料不完整）</p>
          {editor}
        </CardContent>
      </Card>
    );
  }

  const renderRow = (slot: TodayExtras["slots"][number], isPast: boolean) => {
    const started = Date.parse(slot.startsAt) <= nowMs;
    const overridden = exceptions.some((item) => item.ruleId === slot.ruleId && item.slotId === slot.slotId && item.action === "override");
    return (
      <li key={`${slot.ruleId}:${slot.localStartDate}:${slot.slotId}`} className="flex flex-wrap items-baseline gap-2 py-1.5 text-sm">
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
          {overridden && <span className="ml-1 text-[10px] text-[var(--farm-info)]">已调整</span>}
        </span>
        {access.write && !isPast && !started && (
          <span className="ml-auto flex gap-2 text-xs">
            <button
              type="button"
              disabled={!canModify}
              onClick={() => startOverride(slot)}
              className="min-h-9 underline disabled:opacity-50"
            >
              调整这一次
            </button>
            <button
              type="button"
              disabled={!canModify}
              onClick={() => void sendException({ ruleId: slot.ruleId, slotId: slot.slotId, localStartDate: slot.localStartDate }, "cancel")}
              className="min-h-9 text-[var(--farm-danger)] underline disabled:opacity-50"
            >
              取消这一次
            </button>
          </span>
        )}
      </li>
    );
  };

  return (
    <Card className="farm-panel" data-agenda-status={state.status}>
      <CardContent className="space-y-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="farm-display text-lg font-semibold text-[var(--farm-ink)]">固定安排</h2>
          <div className="flex items-center gap-2">
            {selection?.kind === "upcoming" && (
              <span className="text-xs text-[var(--farm-muted)]">{selection.minutes} 分钟后</span>
            )}
            {selection?.kind === "overlap" && (
              <span className="text-xs text-[var(--farm-warning)]">时间有重叠</span>
            )}
            {editor}
          </div>
        </div>
        {state.status === "partial" && (
          <p className="text-xs text-[var(--farm-muted)]">固定安排未加载完整，以下仅为已确认内容。</p>
        )}
        {managementError && (
          <p className="farm-alert-error px-2 py-1 text-xs" role="alert">
            {managementError}
            <button type="button" onClick={() => void loadManagement()} className="ml-2 underline">重新读取</button>
          </p>
        )}
        {actionError && <p className="farm-alert-error px-2 py-1 text-xs" role="alert">{actionError}</p>}
        {current.length === 0 && future.length === 0 && past.length === 0 && (
          <p className="text-sm text-[var(--farm-muted)]">今天没有固定安排</p>
        )}
        <ul aria-label="固定安排列表">
          {[...current, ...future].map((slot) => renderRow(slot, false))}
        </ul>
        {past.length > 0 && (
          <details
            open={showPast}
            onToggle={(event) => setShowPast((event.currentTarget as HTMLDetailsElement).open)}
          >
            <summary className="cursor-pointer text-xs text-[var(--farm-muted)]">已过 · {past.length}</summary>
            <ul className="mt-1 opacity-70">{past.map((slot) => renderRow(slot, true))}</ul>
          </details>
        )}
        {exceptions.length > 0 && (
          <div className="border-t border-[var(--farm-line)] pt-2 text-xs">
            <p className="text-[var(--farm-muted)]">本日变更</p>
            <ul className="mt-1 space-y-1">
              {exceptions.map((item) => (
                <li key={`${item.ruleId}:${item.slotId}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {item.slotId} · {item.action === "cancel" ? "已取消" : `已调整：${item.title ?? ""}`}
                  </span>
                  {access.write && (
                    <button
                      type="button"
                      disabled={!canModify}
                      onClick={() => void sendException(item, "restore")}
                      className="min-h-9 underline disabled:opacity-50"
                    >
                      恢复这一次
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {overrideFor && (
          <div className="rounded-xl border border-[var(--farm-line)] p-3 text-xs" role="group" aria-label="调整这一次">
            <p className="font-semibold text-[var(--farm-ink)]">调整 {overrideFor.localStartDate} 的这一次（原节点 {overrideFor.title}）</p>
            <label className="mt-2 block text-[var(--farm-muted)]">
              标题
              <input
                aria-label="调整后标题"
                value={overrideTitle}
                onChange={(event) => setOverrideTitle(event.target.value)}
                className="farm-input mt-1 h-11 w-full rounded-xl px-3 text-sm"
              />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <label className="text-[var(--farm-muted)]">
                开始
                <input
                  type="time"
                  aria-label="调整后开始时间"
                  value={overrideStart}
                  onChange={(event) => setOverrideStart(event.target.value)}
                  className="farm-input mt-1 h-11 rounded-xl px-2 text-sm"
                />
              </label>
              <label className="flex items-center gap-1 text-[var(--farm-muted)]">
                <input type="checkbox" checked={overrideHasEnd} onChange={(event) => setOverrideHasEnd(event.target.checked)} />
                区间
              </label>
              {overrideHasEnd && (
                <>
                  <label className="text-[var(--farm-muted)]">
                    结束
                    <input
                      type="time"
                      aria-label="调整后结束时间"
                      value={overrideEnd}
                      onChange={(event) => setOverrideEnd(event.target.value)}
                      className="farm-input mt-1 h-11 rounded-xl px-2 text-sm"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[var(--farm-muted)]">
                    <input type="checkbox" checked={overrideNextDay} onChange={(event) => setOverrideNextDay(event.target.checked)} />
                    次日
                  </label>
                </>
              )}
            </div>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => void submitOverride()} disabled={!canModify} className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 disabled:opacity-50">
                保存这一次调整
              </button>
              <button type="button" onClick={() => setOverrideFor(null)} className="min-h-11 px-3 underline">
                取消调整
              </button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
