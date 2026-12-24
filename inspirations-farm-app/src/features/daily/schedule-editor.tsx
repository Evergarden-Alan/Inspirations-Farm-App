"use client";

import { useState } from "react";
import { CalendarClock, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/app-shell/toast";
import { useLogicalDay } from "@/components/app-shell/logical-day-provider";
import { useModalFocus } from "@/lib/modal-focus";
import type { ScheduleRule } from "@/lib/schedule-client";
import type { TodayExtrasState } from "@/features/daily/use-today-extras";

interface EditableSlot {
  slotId: string;
  title: string;
  start: string;
  end: string;
  endDayOffset: 0 | 1;
  hasEnd: boolean;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const WEEKDAYS = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 7, label: "周日" },
];

export function ScheduleEditor({ extras }: { extras: TodayExtrasState }) {
  const { viewDate } = useLogicalDay();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [effectiveFrom, setEffectiveFrom] = useState(viewDate);
  const [effectiveUntil, setEffectiveUntil] = useState("");
  const [slots, setSlots] = useState<EditableSlot[]>([
    { slotId: newId(), title: "", start: "10:00", end: "", endDayOffset: 0, hasEnd: false },
  ]);
  const [ruleId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ baseRevision: string; days: unknown[][] } | null>(null);
  const [pendingOperationId, setPendingOperationId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [manageList, setManageList] = useState<Array<{ ruleId: string; name: string; enabled: boolean }>>([]);

  useModalFocus(open, { current: null }, { current: null }, () => setOpen(false));

  if (extras.status === "disabled") return null;

  async function refreshManagement() {
    try {
      const res = await fetch(`/api/schedule-rules?date=${encodeURIComponent(viewDate)}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { rules?: Array<ScheduleRule & { ruleVersion?: number }> };
      const latest = new Map<string, ScheduleRule & { ruleVersion?: number }>();
      for (const rule of data.rules ?? []) {
        const existing = latest.get(rule.ruleId);
        if (!existing || (rule.ruleVersion ?? 0) > (existing.ruleVersion ?? 0)) latest.set(rule.ruleId, rule);
      }
      setManageList([...latest.values()].map((rule) => ({ ruleId: rule.ruleId, name: rule.name, enabled: rule.enabled })));
    } catch {
      // management list remains as-is
    }
  }

  function commandRule() {
    return {
      ruleId,
      name: name.trim(),
      timezone: "Asia/Shanghai" as const,
      effectiveFrom,
      effectiveUntil: effectiveUntil || null,
      weekdays,
      enabled: true,
      slots: slots.map((slot) => ({
        slotId: slot.slotId,
        title: slot.title.trim(),
        start: slot.start,
        end: slot.hasEnd && slot.end ? slot.end : null,
        endDayOffset: slot.hasEnd ? slot.endDayOffset : 0,
      })),
    };
  }

  async function doPreview() {
    setError(null);
    if (!name.trim()) return setError("请填写规则名称");
    if (weekdays.length === 0) return setError("至少选择一个适用星期");
    if (!slots.every((slot) => slot.title.trim())) return setError("请填写节点标题");
    setBusy(true);
    try {
      const body = {
        operationId: newId(),
        baseRevision: "s0",
        confirmed: true,
        action: "create",
        rule: commandRule(),
      };
      const res = await fetch("/api/schedule-rules/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { baseRevision?: string; preview?: { days?: unknown[][] }; code?: string };
      if (!res.ok || !data.preview) {
        setError(data.code ?? "预览失败");
        return;
      }
      const days = (data.preview.days ?? []).map((day) => (Array.isArray(day) ? day : []));
      if (days.every((day) => day.length === 0)) {
        setError("未来 7 个日历日没有匹配的实例，请检查适用星期与日期");
        return;
      }
      setPreview({ baseRevision: data.baseRevision ?? "s0", days });
    } catch {
      setError("预览失败");
    } finally {
      setBusy(false);
    }
  }

  async function confirmCreate() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const operationId = newId();
    try {
      const res = await fetch("/api/schedule-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operationId,
          baseRevision: preview.baseRevision,
          confirmed: true,
          action: "create",
          rule: commandRule(),
        }),
      });
      const data = (await res.json()) as { state?: string; revision?: string; code?: string };
      if (!res.ok) {
        setError(data.code ?? "保存失败，请重新预览");
        setPreview(null);
        return;
      }
      toast.success("固定安排已保存");
      setOpen(false);
      setPreview(null);
      await refreshManagement();
      window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
    } catch {
      setPendingOperationId(operationId);
      setError("结果待确认，请稍后核对；不会自动重试");
    } finally {
      setBusy(false);
    }
  }

  async function verifyPending() {
    if (!pendingOperationId) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/schedule-operations/${encodeURIComponent(pendingOperationId)}`, { cache: "no-store" });
      const data = (await res.json()) as { state?: string };
      if (data.state === "committed") {
        setPendingOperationId(null);
        setOpen(false);
        toast.success("固定安排已确认保存");
        await refreshManagement();
        window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
      } else {
        setError("结果仍未确认，请稍后重新核对");
      }
    } catch {
      setError("核对失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  async function disableRule(targetRuleId: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/schedule-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operationId: newId(),
          baseRevision: "s0",
          confirmed: true,
          action: "disable",
          ruleId: targetRuleId,
          effectiveFrom: viewDate,
        }),
      });
      if (!res.ok) {
        setError("停用失败，请重新读取");
        return;
      }
      toast.success("固定安排已停用");
      await refreshManagement();
      window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
    } catch {
      setError("停用结果待确认");
    } finally {
      setBusy(false);
    }
  }

  const canAdd = extras.status === "empty" || extras.status === "ready" || extras.status === "partial";

  return (
    <div className="farm-rule-actions flex flex-wrap items-center gap-2">
      {extras.status === "empty" && (
        <span className="text-xs text-[var(--farm-muted)]">还没有固定安排</span>
      )}
      <Button
        type="button"
        variant="outline"
        className="min-h-11 gap-1.5 px-3 text-xs"
        onClick={() => {
          setOpen(true);
          void refreshManagement();
        }}
        disabled={!canAdd}
      >
        <CalendarClock className="size-4" aria-hidden="true" />
        添加安排
      </Button>
      {open && (
        <div
          className="farm-shell-dialog fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] p-0 lg:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-editor-title"
        >
          <div
            className="max-h-[calc(100dvh-1rem)] w-full max-w-[30rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 shadow-2xl lg:rounded-2xl"
            style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="schedule-editor-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">
                添加固定安排
              </h2>
              <button
                type="button"
                aria-label="关闭固定安排编辑"
                onClick={() => setOpen(false)}
                className="flex size-11 items-center justify-center rounded-xl text-[var(--farm-muted)] hover:bg-[var(--farm-paper-deep)]"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            <label className="mt-3 block text-xs text-[var(--farm-muted)]">
              规则名称
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：课程日"
                className="farm-input mt-1 h-11"
              />
            </label>
            <fieldset className="mt-3">
              <legend className="text-xs text-[var(--farm-muted)]">适用星期</legend>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {WEEKDAYS.map((day) => {
                  const active = weekdays.includes(day.value);
                  return (
                    <button
                      key={day.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setWeekdays((current) =>
                          active
                            ? current.filter((value) => value !== day.value)
                            : [...current, day.value].sort((a, b) => a - b)
                        )
                      }
                      className="min-h-11 min-w-11 rounded-xl border border-[var(--farm-line)] px-2 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)]"
                    >
                      {day.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className="text-xs text-[var(--farm-muted)]">
                开始日期
                <Input
                  type="date"
                  value={effectiveFrom}
                  onChange={(event) => setEffectiveFrom(event.target.value)}
                  className="farm-input mt-1 h-11"
                />
              </label>
              <label className="text-xs text-[var(--farm-muted)]">
                结束日期（可选）
                <Input
                  type="date"
                  value={effectiveUntil}
                  onChange={(event) => setEffectiveUntil(event.target.value)}
                  className="farm-input mt-1 h-11"
                />
              </label>
            </div>
            <div className="mt-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--farm-muted)]">固定节点</span>
                <button
                  type="button"
                  onClick={() =>
                    setSlots((current) => [
                      ...current,
                      { slotId: newId(), title: "", start: "10:00", end: "", endDayOffset: 0, hasEnd: false },
                    ])
                  }
                  className="text-xs text-[var(--farm-green)] underline"
                >
                  添加节点
                </button>
              </div>
              {slots.map((slot, index) => (
                <div key={slot.slotId} className="rounded-xl border border-[var(--farm-line)] p-2">
                  <div className="flex items-center gap-2">
                    <Input
                      value={slot.title}
                      onChange={(event) =>
                        setSlots((current) =>
                          current.map((item, i) => (i === index ? { ...item, title: event.target.value } : item))
                        )
                      }
                      placeholder="节点标题"
                      className="farm-input h-11 text-sm"
                    />
                    {slots.length > 1 && (
                      <button
                        type="button"
                        aria-label="删除节点"
                        onClick={() => setSlots((current) => current.filter((_, i) => i !== index))}
                        className="flex size-11 shrink-0 items-center justify-center text-[var(--farm-muted)]"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <Input
                      type="time"
                      aria-label="节点开始时间"
                      value={slot.start}
                      onChange={(event) =>
                        setSlots((current) =>
                          current.map((item, i) => (i === index ? { ...item, start: event.target.value } : item))
                        )
                      }
                      className="farm-input h-11 flex-1 text-sm"
                    />
                    <label className="flex items-center gap-1 text-xs text-[var(--farm-muted)]">
                      <input
                        type="checkbox"
                        checked={slot.hasEnd}
                        onChange={(event) =>
                          setSlots((current) =>
                            current.map((item, i) =>
                              i === index ? { ...item, hasEnd: event.target.checked } : item
                            )
                          )
                        }
                      />
                      区间
                    </label>
                    {slot.hasEnd && (
                      <>
                        <Input
                          type="time"
                          aria-label="节点结束时间"
                          value={slot.end}
                          onChange={(event) =>
                            setSlots((current) =>
                              current.map((item, i) => (i === index ? { ...item, end: event.target.value } : item))
                            )
                          }
                          className="farm-input h-11 flex-1 text-sm"
                        />
                        <label className="flex items-center gap-1 text-xs text-[var(--farm-muted)]">
                          <input
                            type="checkbox"
                            checked={slot.endDayOffset === 1}
                            onChange={(event) =>
                              setSlots((current) =>
                                current.map((item, i) =>
                                  i === index ? { ...item, endDayOffset: event.target.checked ? 1 : 0 } : item
                                )
                              )
                            }
                          />
                          次日
                        </label>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {error && (
              <p className="farm-alert-error mt-3 px-3 py-2 text-xs" role="alert">{error}</p>
            )}
            {pendingOperationId && (
              <div className="farm-alert-error mt-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs" role="alert">
                <span>结果待确认，请核对后再重试</span>
                <button type="button" onClick={() => void verifyPending()} disabled={busy} className="underline">
                  核对结果
                </button>
              </div>
            )}
            {preview && (
              <div className="mt-3 rounded-xl border border-[var(--farm-line)] p-3 text-xs text-[var(--farm-ink)]">
                <p className="font-semibold">未来 7 个日历日预览（北京时间）</p>
                <ul className="mt-1 space-y-1">
                  {preview.days.map((day, index) => (
                    <li key={index} className="text-[var(--farm-muted)]">
                      第 {index + 1} 天：{day.length} 个节点
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              {!preview ? (
                <Button
                  type="button"
                  onClick={() => void doPreview()}
                  disabled={busy}
                  className="farm-primary-button h-11 px-4"
                >
                  预览 7 天
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setPreview(null)}
                    disabled={busy}
                    className="h-11 px-4"
                  >
                    返回修改
                  </Button>
                  <Button
                    type="button"
                    onClick={() => void confirmCreate()}
                    disabled={busy}
                    className="farm-primary-button h-11 px-4"
                  >
                    确认保存
                  </Button>
                </>
              )}
            </div>
            {manageList.length > 0 && (
              <div className="mt-4 border-t border-[var(--farm-line)] pt-3">
                <p className="text-xs text-[var(--farm-muted)]">已有固定安排</p>
                <ul className="mt-1 space-y-1">
                  {manageList.map((rule) => (
                    <li key={rule.ruleId} className="flex items-center justify-between gap-2 text-sm">
                      <span>{rule.name}</span>
                      {rule.enabled ? (
                        <button
                          type="button"
                          onClick={() => void disableRule(rule.ruleId)}
                          disabled={busy}
                          className="text-xs text-[var(--farm-danger)] underline"
                        >
                          停用
                        </button>
                      ) : (
                        <span className="text-xs text-[var(--farm-muted)]">已停用</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
