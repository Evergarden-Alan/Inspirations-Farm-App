"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarClock, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/app-shell/toast";
import { useLogicalDay } from "@/components/app-shell/logical-day-provider";
import { getBeijingDateString } from "@/lib/beijing-time";
import {
  defaultDisableEffectiveDate,
  defaultRuleEffectiveDate,
  hasStartedSlotToday,
  suggestionAfterStarted,
} from "./schedule-effective";
import { useModalFocus } from "@/lib/modal-focus";
import {
  getScheduleOperation,
  postScheduleCommand,
  readScheduleManagement,
  type ScheduleManagement,
  type ScheduleRule,
} from "@/lib/schedule-client";
import type { TodayExtrasState } from "@/features/daily/use-today-extras";
import { useSchedulePending, useSchedulePendingRegistry } from "./schedule-pending-provider";
import { newScheduleOperationId } from "./schedule-pending";

export interface ScheduleAccess {
  read: boolean;
  write: boolean;
}

interface EditableSlot {
  slotId: string;
  title: string;
  start: string;
  end: string;
  endDayOffset: 0 | 1;
  hasEnd: boolean;
}

interface PreviewDay {
  rows: Array<{ ruleId: string; slotId: string; localStartDate: string; title: string; startsAt: string; endsAt: string | null }>;
}

interface PreviewState {
  baseRevision: string;
  days: PreviewDay[];
  affected: Array<{ ruleId: string; localStartDate: string; slotId: string; action: string; state?: string }>;
  signature: string;
  action: string;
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

const ERROR_LABEL: Record<string, string> = {
  STALE_REVISION: "内容已更新，请重新预览后再确认",
  RULE_EXISTS: "规则已存在，请重新读取",
  RULE_NOT_FOUND: "规则不存在，请重新读取",
  TARGET_MISSING: "该节点不存在或已取消，请重新读取",
  SLOT_STARTED: "已经开始或结束的节点不能修改或取消",
  FUTURE_VERSION_EXISTS: "该规则已有更晚生效的版本，请先核对再修改",
  AFFECTED_EXCEPTIONS_REQUIRE_CONFIRM: "变更会影响已有的单日例外，请确认后再保存",
  OPERATION_ID_CONFLICT: "操作编号冲突，请核对原操作",
  INVALID_COMMAND: "输入不符合要求，请检查后重试",
  RULE_MISMATCH: "规则不匹配，请重新读取",
  CAPACITY_EXCEEDED: "该规则会让某一天的固定安排超过 128 条，无法保存",
};

function errorText(code: string | undefined, fallback: string): string {
  return (code && ERROR_LABEL[code]) || fallback;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function sameOriginRequest(url: string, init?: RequestInit) {
  return fetch(url, { ...init, credentials: "same-origin" });
}

function currentTimeMs(): number {
  return Date.now();
}

function expandSlotsStarted(
  rule: ScheduleRule & { ruleVersion?: number },
  today: string,
): Array<{ startsAt: string }> {
  if (!rule.enabled) return [];
  if (rule.effectiveFrom > today) return [];
  if (rule.effectiveUntil !== null && today > rule.effectiveUntil) return [];
  const weekday = new Date(`${today}T12:00:00+08:00`).getUTCDay() || 7;
  if (!rule.weekdays.includes(weekday)) return [];
  return rule.slots.map((slot) => ({ startsAt: `${today}T${slot.start}:00+08:00` }));
}

function localTime(iso: string): string {
  return iso.slice(11, 16);
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(":").map(Number);
  const total = (h * 60 + m + minutes) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function ScheduleEditor({
  extras,
  access,
  onChanged,
}: {
  extras: TodayExtrasState;
  access: ScheduleAccess;
  onChanged?: () => void;
}) {
  const { viewDate } = useLogicalDay();
  const [today, setToday] = useState(() => getBeijingDateString());
  useEffect(() => {
    const timer = window.setInterval(() => setToday(getBeijingDateString()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const registry = useSchedulePendingRegistry();
  const pendingRecords = useSchedulePending();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"create" | "revise" | "disable" | "manage">("create");
  const [name, setName] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [disableEffectiveFrom, setDisableEffectiveFrom] = useState(today);
  const [slotsStartedToday, setSlotsStartedToday] = useState(false);
  const [effectiveUntil, setEffectiveUntil] = useState("");
  const [slots, setSlots] = useState<EditableSlot[]>([
    { slotId: newId(), title: "", start: "10:00", end: "", endDayOffset: 0, hasEnd: false },
  ]);
  const [ruleId, setRuleId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [confirmAffected, setConfirmAffected] = useState(false);
  const [management, setManagement] = useState<ScheduleManagement | null>(null);
  const [managementError, setManagementError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useModalFocus(open, dialogRef, closeRef, close);

  useEffect(() => {
    if (!open) return;
    function onOtherModal(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      if (id && id !== "schedule-editor") close();
    }
    window.addEventListener("farm:modal-open", onOtherModal);
    window.dispatchEvent(new CustomEvent("farm:modal-open", { detail: "schedule-editor" }));
    return () => window.removeEventListener("farm:modal-open", onOtherModal);
  }, [close, open]);

  useEffect(() => {
    const active = pendingRecords.length > 0;
    if (!active) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [pendingRecords.length]);

  const touch = () => {
    setPreview(null);
    setConfirmAffected(false);
  };

  async function refreshManagement() {
    if (!access.read) return;
    setManagementError(null);
    try {
      const data = await readScheduleManagement(viewDate, {
        request: sameOriginRequest,
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      setManagement(data);
      const started = hasStartedSlotToday(
        (data.rules ?? []).flatMap((rule) => expandSlotsStarted(rule, today)),
        today,
        currentTimeMs(),
      );
      setSlotsStartedToday(started);
    } catch {
      setManagementError("暂时无法读取已有固定安排");
    }
  }

  function openCreate() {
    setMode("create");
    setName("");
    setWeekdays([]);
    setEffectiveFrom(defaultRuleEffectiveDate({
      today,
      ruleEffectiveFrom: today,
      hasStartedToday: slotsStartedToday,
    }));
    setDisableEffectiveFrom(defaultDisableEffectiveDate({ today, hasStartedToday: slotsStartedToday }));
    setEffectiveUntil("");
    setSlots([{ slotId: newId(), title: "", start: "10:00", end: "", endDayOffset: 0, hasEnd: false }]);
    setRuleId(newId());
    setError(null);
    setPreview(null);
    setConfirmAffected(false);
    touch();
    setOpen(true);
    void refreshManagement();
  }

  function openRevise(rule: ScheduleRule) {
    const version = rule as ScheduleRule & { ruleVersion?: number };
    setMode("revise");
    setRuleId(rule.ruleId);
    setName(rule.name);
    setWeekdays(rule.weekdays);
    setEffectiveFrom(defaultRuleEffectiveDate({
      today,
      ruleEffectiveFrom: rule.effectiveFrom,
      hasStartedToday: slotsStartedToday,
    }));
    setDisableEffectiveFrom(defaultDisableEffectiveDate({ today, hasStartedToday: slotsStartedToday }));
    setEffectiveUntil(rule.effectiveUntil ?? "");
    setSlots(rule.slots.map((slot) => ({
      slotId: slot.slotId,
      title: slot.title,
      start: slot.start,
      end: slot.end ?? "",
      endDayOffset: slot.endDayOffset,
      hasEnd: slot.end !== null,
    })));
    setError(null);
    setPreview(null);
    setConfirmAffected(false);
    touch();
    setOpen(true);
    void refreshManagement();
    void version;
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

  function signatureFor(command: Record<string, unknown>): string {
    return JSON.stringify(command);
  }

  function validateLocal(command: ReturnType<typeof commandRule>, action: string): string | null {
    if (!command.name) return "请填写规则名称";
    if (command.weekdays.length === 0) return "至少选择一个适用星期";
    if (!command.effectiveFrom || !/^\d{4}-\d{2}-\d{2}$/.test(command.effectiveFrom)) return "请选择开始日期";
    if (command.effectiveUntil && command.effectiveUntil < command.effectiveFrom) return "结束日期不能早于开始日期";
    if (!command.slots.every((slot) => slot.title)) return "请填写节点标题";
    for (const slot of command.slots) {
      if (/[\u0000-\u001f\u007f-\u009f]/.test(slot.title)) return "节点标题不能包含换行或控制字符";
      if (slot.end !== null && slot.end === slot.start && slot.endDayOffset === 0) return "结束时间必须晚于开始时间";
    }
    if (action === "revise" && !command.ruleId) return "缺少规则";
    return null;
  }

  async function requestPreview(action: "create" | "revise" | "disable", sourceRule?: ScheduleRule) {
    setError(null);
    let body: Record<string, unknown>;
    let signature: string;
    if (action === "disable") {
      const rev = management?.revision ?? "s0";
      const disableRuleId = sourceRule?.ruleId ?? ruleId;
      body = {
        operationId: newScheduleOperationId(),
        baseRevision: rev,
        confirmed: true,
        action: "disable",
        ruleId: disableRuleId,
        effectiveFrom: disableEffectiveFrom,
      };
      signature = signatureFor({ action: "disable", ruleId: disableRuleId, baseRevision: rev, effectiveFrom: disableEffectiveFrom });
    } else {
      const rule = commandRule();
      const validation = validateLocal(rule, action);
      if (validation) {
        setError(validation);
        return;
      }
      const command = action === "revise" && confirmAffected ? { confirmAffected: true } : {};
      body = {
        operationId: newScheduleOperationId(),
        baseRevision: management?.revision ?? "s0",
        confirmed: true,
        action,
        rule: action === "revise" && sourceRule ? { ...rule } : rule,
        ...command,
      };
      signature = signatureFor({ action, rule: body.rule, baseRevision: body.baseRevision });
    }
    setBusy(true);
    try {
      const res = await postScheduleCommand("/api/schedule-rules/preview", body, {
        request: sameOriginRequest,
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      if (res.status !== 200 || !res.data.preview) {
        setError(errorText(typeof res.data.code === "string" ? res.data.code : undefined, "预览失败，请重新读取"));
        setPreview(null);
        return;
      }
      const previewData = res.data.preview as { days?: PreviewDay[]; affected?: Array<{ ruleId: string; localStartDate: string; slotId: string; action: string; state?: string }> };
      const days = (previewData.days ?? []).map((day) => (Array.isArray(day) ? { rows: day } : day));
      if (action !== "disable" && days.every((day) => day.rows.length === 0)) {
        setError("未来 7 个日历日没有匹配的实例，请检查适用星期与日期");
        setPreview(null);
        return;
      }
      setPreview({
        baseRevision: typeof res.data.baseRevision === "string" ? res.data.baseRevision : (management?.revision ?? "s0"),
        days,
        affected: previewData.affected ?? [],
        signature,
        action,
      });
      setConfirmAffected(false);
    } catch {
      setError("预览失败，请检查网络后重试");
    } finally {
      setBusy(false);
    }
  }

  async function submitCommand(
    path: string,
    body: Record<string, unknown>,
    target: string,
    successMessage: string,
    onDone?: () => void,
  ) {
    const operationId = String(body.operationId);
    const record = registry.reserve(operationId, target, body, path);
    if (!record) {
      setError("已有同一目标的修改待确认，请先核对结果");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await postScheduleCommand(path, body, {
        request: sameOriginRequest,
        signal: new AbortController().signal,
        budgetMs: 3000,
      });
      if (result.status === 200) {
        registry.clear(operationId);
        toast.success(successMessage);
        onDone?.();
        window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
        onChanged?.();
        await refreshManagement();
        return;
      }
      if (result.status === 400 || result.status === 409) {
        registry.clear(operationId);
        setError(errorText(typeof result.data.code === "string" ? result.data.code : undefined, "操作未接受"));
        await refreshManagement();
        return;
      }
      if (result.status === 503 && result.data.code === "SCHEDULE_WRITE_DISABLED") {
        registry.clear(operationId);
        setError("当前为只读模式，不能修改固定安排");
        return;
      }
      registry.markPending(operationId);
      setError("结果待确认，请到页面顶部核对；不会自动重试");
    } catch {
      registry.markPending(operationId);
      setError("结果待确认，请到页面顶部核对；不会自动重试");
    } finally {
      setBusy(false);
    }
  }

  async function confirmCreateOrRevise() {
    if (!preview) return;
    const action = preview.action;
    const rule = commandRule();
    const command: Record<string, unknown> = {
      operationId: newScheduleOperationId(),
      baseRevision: preview.baseRevision,
      confirmed: true,
      action,
      rule,
    };
    if (preview.affected.length > 0) {
      if (!confirmAffected) {
        setError("请先确认受影响单日例外的处理方式");
        return;
      }
      command.confirmAffected = true;
    }
    await submitCommand(
      "/api/schedule-rules",
      command,
      `rule:${rule.ruleId}`,
      action === "create" ? "固定安排已保存" : "固定安排已更新",
      () => {
        setOpen(false);
        setPreview(null);
      },
    );
  }

  async function confirmDisable() {
    if (!preview) return;
    const command: Record<string, unknown> = {
      operationId: newScheduleOperationId(),
      baseRevision: preview.baseRevision,
      confirmed: true,
      action: "disable",
      ruleId,
      effectiveFrom: disableEffectiveFrom,
    };
    if (preview.affected.length > 0) {
      if (!confirmAffected) {
        setError("请先确认受影响单日例外的处理方式");
        return;
      }
      command.confirmAffected = true;
    }
    await submitCommand(
      "/api/schedule-rules",
      command,
      `rule:${ruleId}`,
      "固定安排已停用",
      () => {
        setPreview(null);
        setOpen(false);
      },
    );
  }

  async function verifyPending(operationId: string) {
    setBusy(true);
    try {
      const result = await getScheduleOperation(operationId, {
        request: sameOriginRequest,
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      if (result.status === 200 && result.data.state === "committed") {
        registry.clear(operationId);
        setError(null);
        toast.success("固定安排变更已确认");
        window.dispatchEvent(new CustomEvent("farm:schedule-updated"));
        onChanged?.();
        await refreshManagement();
      } else {
        setError("结果仍未确认，请稍后重新核对");
      }
    } catch {
      setError("核对失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  if (extras.status === "disabled") return null;
  const targetPending = pendingRecords.filter((record) => record.command.action !== undefined);
  const activeRules = (() => {
    if (!management) return [] as Array<ScheduleRule & { ruleVersion?: number }>;
    const latest = new Map<string, ScheduleRule & { ruleVersion?: number }>();
    for (const rule of management.rules) {
      const current = latest.get(rule.ruleId);
      if (!current || (rule.ruleVersion ?? 0) > (current.ruleVersion ?? 0)) latest.set(rule.ruleId, rule);
    }
    return [...latest.values()];
  })();
  const previewStale = preview !== null && preview.signature !== (
    mode === "disable"
      ? signatureFor({ action: "disable", ruleId, baseRevision: management?.revision ?? "s0", effectiveFrom: disableEffectiveFrom })
      : signatureFor({ action: mode, rule: commandRule(), baseRevision: management?.revision ?? "s0" })
  );

  const canManage = access.read;
  const canWrite = access.write;
  const dialog = open && mounted ? (
    <div
      className="farm-shell-dialog fixed inset-0 z-[80] flex items-end justify-center bg-[var(--farm-overlay)] p-0 lg:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="schedule-editor-title"
    >
      <div
        ref={dialogRef}
        className="max-h-[calc(100dvh-1rem)] w-full max-w-[30rem] overflow-y-auto rounded-t-2xl bg-[var(--farm-paper)] p-4 shadow-2xl lg:rounded-2xl"
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="schedule-editor-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">
            {mode === "create" ? "添加固定安排" : mode === "revise" ? "从指定日期起编辑规则" : mode === "disable" ? "停用固定安排" : "固定安排管理"}
          </h2>
          <button
            ref={closeRef}
            type="button"
            aria-label="关闭固定安排编辑"
            onClick={close}
            className="flex size-11 items-center justify-center rounded-xl text-[var(--farm-muted)] hover:bg-[var(--farm-paper-deep)]"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        {mode !== "manage" && (
        <>
        <label className="mt-3 block text-xs text-[var(--farm-muted)]">
          规则名称
          <Input
            value={name}
            disabled={!canWrite || mode === "disable"}
            onChange={(event) => { setName(event.target.value); touch(); }}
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
                  disabled={!canWrite || mode === "disable"}
                  aria-pressed={active}
                  onClick={() => {
                    setWeekdays((current) =>
                      active ? current.filter((value) => value !== day.value)
                        : [...current, day.value].sort((a, b) => a - b));
                    touch();
                  }}
                  className="min-h-11 min-w-11 rounded-xl border border-[var(--farm-line)] px-2 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
                >
                  {day.label}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="text-xs text-[var(--farm-muted)]">
            {mode === "disable" ? "生效日期（停用从该日起）" : "开始日期（生效日）"}
            <Input
              type="date"
              aria-label={mode === "disable" ? "停用生效日期" : "规则开始日期"}
              value={mode === "disable" ? disableEffectiveFrom : effectiveFrom}
              disabled={!canWrite}
              onChange={(event) => {
                if (mode === "disable") setDisableEffectiveFrom(event.target.value);
                else setEffectiveFrom(event.target.value);
                touch();
              }}
              className="farm-input mt-1 h-11"
            />
            {(mode === "disable" ? disableEffectiveFrom : effectiveFrom) <= today && slotsStartedToday && (
              <span className="mt-1 block text-[11px] text-[var(--farm-warning)]">
                今天已有开始的节点；建议从 {suggestionAfterStarted(mode === "disable" ? disableEffectiveFrom : effectiveFrom, today)} 起生效。
              </span>
            )}
          </label>
          <label className="text-xs text-[var(--farm-muted)]">
            结束日期（可选）
            <Input
              type="date"
              value={effectiveUntil}
              disabled={!canWrite || mode === "disable"}
              onChange={(event) => { setEffectiveUntil(event.target.value); touch(); }}
              className="farm-input mt-1 h-11"
            />
          </label>
        </div>
        {mode !== "disable" && (
          <div className="mt-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-[var(--farm-muted)]">固定节点</span>
              <button
                type="button"
                disabled={!canWrite}
                onClick={() => {
                  setSlots((current) => [
                    ...current,
                    { slotId: newId(), title: "", start: "10:00", end: "", endDayOffset: 0, hasEnd: false },
                  ]);
                  touch();
                }}
                className="text-xs text-[var(--farm-green)] underline disabled:opacity-50"
              >
                添加节点
              </button>
            </div>
            {slots.map((slot, index) => (
              <div key={slot.slotId} className="rounded-xl border border-[var(--farm-line)] p-2">
                <div className="flex items-center gap-2">
                  <Input
                    value={slot.title}
                    disabled={!canWrite}
                    onChange={(event) => {
                      setSlots((current) =>
                        current.map((item, i) => (i === index ? { ...item, title: event.target.value } : item)));
                      touch();
                    }}
                    placeholder="节点标题"
                    className="farm-input h-11 text-sm"
                  />
                  {slots.length > 1 && (
                    <button
                      type="button"
                      aria-label="删除节点"
                      disabled={!canWrite}
                      onClick={() => {
                        setSlots((current) => current.filter((_, i) => i !== index));
                        touch();
                      }}
                      className="flex size-11 shrink-0 items-center justify-center text-[var(--farm-muted)] disabled:opacity-50"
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
                    disabled={!canWrite}
                    onChange={(event) => {
                      setSlots((current) =>
                        current.map((item, i) => (i === index ? { ...item, start: event.target.value } : item)));
                      touch();
                    }}
                    className="farm-input h-11 flex-1 text-sm"
                  />
                  <label className="flex items-center gap-1 text-xs text-[var(--farm-muted)]">
                    <input
                      type="checkbox"
                      checked={slot.hasEnd}
                      disabled={!canWrite}
                      onChange={(event) => {
                        setSlots((current) =>
                          current.map((item, i) =>
                            i === index ? { ...item, hasEnd: event.target.checked, end: event.target.checked ? (item.end || addMinutes(item.start, 30)) : "" } : item));
                        touch();
                      }}
                    />
                    区间
                  </label>
                  {slot.hasEnd && (
                    <>
                      <Input
                        type="time"
                        aria-label="节点结束时间"
                        value={slot.end}
                        disabled={!canWrite}
                        onChange={(event) => {
                          setSlots((current) =>
                            current.map((item, i) => (i === index ? { ...item, end: event.target.value } : item)));
                          touch();
                        }}
                        className="farm-input h-11 flex-1 text-sm"
                      />
                      <label className="flex items-center gap-1 text-xs text-[var(--farm-muted)]">
                        <input
                          type="checkbox"
                          checked={slot.endDayOffset === 1}
                          disabled={!canWrite}
                          onChange={(event) => {
                            setSlots((current) =>
                              current.map((item, i) =>
                                i === index ? { ...item, endDayOffset: event.target.checked ? 1 : 0 } : item));
                            touch();
                          }}
                        />
                        次日
                      </label>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        </>
        )}
        {error && (
          <p className="farm-alert-error mt-3 px-3 py-2 text-xs" role="alert">{error}</p>
        )}
        {preview && previewStale && (
          <p className="mt-2 text-xs text-[var(--farm-warning)]" role="status">内容已修改，请重新预览后再确认。</p>
        )}
        {preview && !previewStale && (
          <div className="mt-3 rounded-xl border border-[var(--farm-line)] p-3 text-xs text-[var(--farm-ink)]">
            <p className="font-semibold">未来 7 个日历日预览（北京时间）</p>
            {preview.action === "disable" ? (
              <p className="mt-1 text-[var(--farm-muted)]">停用后从 {disableEffectiveFrom} 起不再展开该规则的节点。</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {preview.days.map((day, index) => {
                  const rows = day.rows ?? [];
                  return (
                    <li key={index} className="text-[var(--farm-muted)]">
                      第 {index + 1} 天：{rows.length} 个节点
                      {rows.length > 0 && (
                        <span className="ml-1">
                          {rows.map((row) => `${row.localStartDate} ${localTime(row.startsAt)} ${row.title}${row.endsAt && row.endsAt.slice(0, 10) !== row.startsAt.slice(0, 10) ? "（跨日）" : ""}`).join("；")}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {preview.affected.length > 0 && (
              <div className="mt-2 rounded-xl bg-[var(--farm-warning-bg)] p-2 text-[var(--farm-warning)]">
                <p>此变更会影响 {preview.affected.length} 个已有单日例外（不会删除，确认后保存）：</p>
                <ul className="mt-1 space-y-0.5">
                  {preview.affected.map((item) => (
                    <li key={`${item.ruleId}:${item.localStartDate}:${item.slotId}`}>
                      {item.localStartDate} · {item.slotId} · {item.action === "cancel" ? "已取消" : "已调整"} ·{" "}
                      {item.state === "reactivated" ? "重新生效" : "暂不适用"}
                    </li>
                  ))}
                </ul>
                <label className="mt-1 flex items-center gap-2">
                  <input type="checkbox" checked={confirmAffected} onChange={(event) => setConfirmAffected(event.target.checked)} />
                  我已知悉，继续保存
                </label>
              </div>
            )}
          </div>
        )}
        {targetPending.length > 0 && (
          <div className="farm-alert-error mt-3 space-y-1 px-3 py-2 text-xs" role="alert">
            {targetPending.map((record) => (
              <div key={record.operationId} className="flex flex-wrap items-center justify-between gap-2">
                <span>有固定安排修改结果待确认；不会自动重试</span>
                <button type="button" onClick={() => void verifyPending(record.operationId)} disabled={busy} className="underline">
                  核对结果
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="mt-4 flex items-center justify-end gap-2">
          {canWrite && mode !== "disable" && mode !== "manage" && !preview && (
            <Button
              type="button"
              onClick={() => void requestPreview(mode === "create" ? "create" : "revise")}
              disabled={busy}
              className="farm-primary-button h-11 px-4"
            >
              预览 7 天
            </Button>
          )}
          {canWrite && mode === "disable" && !preview && (
            <Button
              type="button"
              onClick={() => {
                const rule = activeRules.find((item) => item.ruleId === ruleId);
                void requestPreview("disable", rule);
              }}
              disabled={busy || !management}
              className="farm-primary-button h-11 px-4"
            >
              预览停用影响
            </Button>
          )}
          {canWrite && preview && !previewStale && (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => { setPreview(null); setConfirmAffected(false); }}
                disabled={busy}
                className="h-11 px-4"
              >
                返回修改
              </Button>
              <Button
                type="button"
                onClick={() => void (preview.action === "disable" ? confirmDisable() : confirmCreateOrRevise())}
                disabled={busy || (preview.affected.length > 0 && !confirmAffected)}
                className="farm-primary-button h-11 px-4"
              >
                确认保存
              </Button>
            </>
          )}
        </div>
        {mode !== "create" && (
          <div className="mt-4 border-t border-[var(--farm-line)] pt-3">
            <p className="text-xs text-[var(--farm-muted)]">已有固定安排（版本 {management?.revision ?? "—"}）</p>
            {managementError && (
              <p className="farm-alert-error mt-2 px-2 py-1 text-xs" role="alert">
                {managementError}
                <button type="button" onClick={() => void refreshManagement()} className="ml-2 underline">重新读取</button>
              </p>
            )}
            {activeRules.length === 0 && !managementError && (
              <p className="mt-1 text-xs text-[var(--farm-muted)]">还没有固定安排。</p>
            )}
            <ul className="mt-1 space-y-1">
              {activeRules.map((rule) => (
                <li key={rule.ruleId} className="rounded-xl border border-[var(--farm-line)] p-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>{rule.name} · {rule.enabled ? "启用" : "已停用"} · {rule.effectiveFrom} 起</span>
                    {canWrite && (
                      <span className="flex gap-2 text-xs">
                        {rule.enabled && (
                          <>
                            <button type="button" onClick={() => openRevise(rule)} className="underline">编辑规则</button>
                            <button
                              type="button"
                              onClick={() => { setRuleId(rule.ruleId); setMode("disable"); setPreview(null); setError(null); touch(); }}
                              className="text-[var(--farm-danger)] underline"
                            >
                              停用
                            </button>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className="farm-rule-actions flex flex-wrap items-center gap-2">
      {extras.status === "empty" && (
        <span className="text-xs text-[var(--farm-muted)]">还没有固定安排</span>
      )}
      <Button
        type="button"
        variant="outline"
        className="min-h-11 gap-1.5 px-3 text-xs"
        onClick={openCreate}
        disabled={!canManage}
      >
        <CalendarClock className="size-4" aria-hidden="true" />
        添加安排
      </Button>
      {canManage && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 px-3 text-xs"
          onClick={() => { setMode("manage"); setRuleId(""); setError(null); setPreview(null); touch(); setOpen(true); void refreshManagement(); }}
        >
          管理安排
        </Button>
      )}
      {mounted && dialog ? createPortal(dialog, document.body) : null}
    </div>
  );
}
