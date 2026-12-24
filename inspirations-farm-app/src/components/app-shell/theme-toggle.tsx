"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Clock3, Moon, Sun, X } from "lucide-react";
import { useTheme, type Theme } from "@/lib/use-theme";
import { useModalFocus } from "@/lib/modal-focus";
import {
  DEFAULT_THEME_HOURS,
  fieldsToMinute,
  minuteToFields,
  parseThemeHours as parseHours,
  serializeThemeHours,
  THEME_HOURS_KEY,
  type ThemeHours,
} from "@/lib/theme-schedule";

const OPTIONS: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: "light", label: "浅色", icon: Sun },
  { id: "auto", label: "自动", icon: Clock3 },
  { id: "dark", label: "暗色静心", icon: Moon },
];

function readHours(): ThemeHours {
  if (typeof window === "undefined") return { ...DEFAULT_THEME_HOURS };
  try {
    return parseHours(window.localStorage.getItem(THEME_HOURS_KEY));
  } catch {
    return { ...DEFAULT_THEME_HOURS };
  }
}

export function ThemeToggle() {
  const { theme, resolvedTheme, setTheme, setThemeHours } = useTheme();
  const [open, setOpen] = useState(false);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const [startField, setStartField] = useState(() => minuteToFields(DEFAULT_THEME_HOURS.start));
  const [endField, setEndField] = useState(() => minuteToFields(DEFAULT_THEME_HOURS.end));
  const [hoursError, setHoursError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);
  useModalFocus(open, dialogRef, closeButtonRef, close);

  function toggleOpen() {
    if (!open) {
      const hours = readHours();
      setStartField(minuteToFields(hours.start));
      setEndField(minuteToFields(hours.end));
      setHoursError(null);
    } else {
      close();
      return;
    }
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onOtherModal(event: Event) {
      const detail = (event as CustomEvent<string>).detail;
      if (detail && detail !== "appearance") close();
    }
    window.addEventListener("farm:modal-open", onOtherModal);
    return () => window.removeEventListener("farm:modal-open", onOtherModal);
  }, [close, open]);

  useEffect(() => {
    if (open) window.dispatchEvent(new CustomEvent("farm:modal-open", { detail: "appearance" }));
  }, [open]);

  function applyHours() {
    const start = fieldsToMinute(startField);
    const end = fieldsToMinute(endField);
    if (start === null || end === null || start === end) {
      setHoursError("请输入两个不同的时刻，全天暗色请直接选「暗色静心」。");
      return;
    }
    try {
      window.localStorage.setItem(THEME_HOURS_KEY, serializeThemeHours({ start, end }));
    } catch {
      // In-memory preference still applies for this page.
    }
    setThemeHours({ start, end });
    setTheme("auto");
    setHoursError(null);
    close();
  }

  const activeLabel = theme === "dark" ? "暗色静心" : theme === "light" ? "浅色" : "自动";

  const dialog = (
    <div
      ref={dialogRef}
      className="farm-appearance-dialog fixed inset-x-0 bottom-0 z-[70] max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-t-2xl border-t border-[var(--farm-line)] bg-[var(--farm-paper)] p-4 shadow-2xl lg:inset-auto lg:right-6 lg:top-[4.5rem] lg:w-[20rem] lg:rounded-2xl lg:border"
      style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="appearance-title"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="appearance-title" className="farm-display text-lg font-semibold text-[var(--farm-ink)]">
          外观与定时切换
        </h2>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={close}
          aria-label="关闭外观设置"
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-[var(--farm-muted)] hover:bg-[var(--farm-paper-deep)]"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <p className="mt-1 text-xs text-[var(--farm-muted)]">
        当前{resolvedTheme === "dark" ? "暗色静心" : "浅色田园"} · 切换外观不会开始或结束计时。
      </p>
      <div className="mt-3 flex items-center gap-1 rounded-2xl bg-[var(--farm-paper-deep)] p-1" role="group" aria-label="显示方式">
        {OPTIONS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTheme(id)}
            aria-pressed={theme === id}
            className="min-h-11 min-w-0 flex-1 rounded-xl px-2 text-sm font-medium text-[var(--farm-ink)] aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)]"
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <label className="text-xs text-[var(--farm-muted)]">
          进入暗色
          <input
            type="time"
            value={startField}
            onChange={(event) => setStartField(event.target.value)}
            className="farm-input mt-1.5 h-11 w-full rounded-xl px-2.5 text-base"
          />
        </label>
        <label className="text-xs text-[var(--farm-muted)]">
          恢复浅色
          <input
            type="time"
            value={endField}
            onChange={(event) => setEndField(event.target.value)}
            className="farm-input mt-1.5 h-11 w-full rounded-xl px-2.5 text-base"
          />
        </label>
      </div>
      {hoursError && (
        <p className="farm-alert-error mt-2 px-3 py-2 text-xs" role="alert">
          {hoursError}
        </p>
      )}
      <p className="mt-2 text-xs text-[var(--farm-muted)]">
        手动选择后保持不变，选「自动」恢复定时。
      </p>
      <button
        type="button"
        onClick={applyHours}
        className="farm-primary-button mt-3 min-h-11 w-full rounded-xl px-4 text-sm font-semibold"
      >
        应用时段并切至自动
      </button>
    </div>
  );

  return (
    <>
      <div className="farm-theme-switcher" role="group" aria-label="界面主题">
        <div className="hidden items-center gap-[0.15rem] lg:flex">
          {OPTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTheme(id)}
              aria-label={id === "auto" ? "自动模式" : label === "浅色" ? "浅色模式" : "暗色模式"}
              aria-pressed={theme === id}
              title={label}
              className="farm-theme-option touch-manipulation"
            >
              <Icon className="size-3.5" strokeWidth={1.9} />
            </button>
          ))}
        </div>
        <button
          ref={triggerRef}
          type="button"
          onClick={toggleOpen}
          aria-label={`外观与定时切换，${activeLabel}，当前${resolvedTheme === "dark" ? "暗色" : "浅色"}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          title="外观与定时切换"
          className="farm-theme-option farm-theme-settings farm-theme-settings-trigger min-h-11 min-w-11 touch-manipulation"
        >
          <Clock3 className="size-4" strokeWidth={1.9} />
        </button>
      </div>

      {open && mounted && createPortal(dialog, document.body)}
    </>
  );
}
