"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_THEME_HOURS,
  isDarkMinute,
  parseThemeHours,
  THEME_HOURS_KEY,
  type ThemeHours,
} from "./theme-schedule";

export type Theme = "light" | "dark" | "auto";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "theme";
const THEME_EVENT = "farm:theme-change";

function isTheme(value: string | null): value is Theme {
  return value === "light" || value === "dark" || value === "auto";
}

function getStoredTheme(): Theme {
  if (typeof window === "undefined") return "auto";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isTheme(stored) ? stored : "auto";
  } catch {
    return "auto";
  }
}

function getStoredThemeHours(): ThemeHours {
  if (typeof window === "undefined") return { ...DEFAULT_THEME_HOURS };
  try {
    return parseThemeHours(window.localStorage.getItem(THEME_HOURS_KEY));
  } catch {
    return { ...DEFAULT_THEME_HOURS };
  }
}

export function resolveAutoTheme(now: Date = new Date(), hours: ThemeHours = DEFAULT_THEME_HOURS): ResolvedTheme {
  const minute = now.getHours() * 60 + now.getMinutes();
  return isDarkMinute(minute, hours.start, hours.end) ? "dark" : "light";
}

export function getAutoTheme(now: Date = new Date()): ResolvedTheme {
  return resolveAutoTheme(now, getStoredThemeHours());
}

function subscribe(onStoreChange: () => void) {
  function handleStorage(event: StorageEvent) {
    if (event.key === STORAGE_KEY || event.key === THEME_HOURS_KEY || event.key === null) {
      onStoreChange();
    }
  }

  window.addEventListener("storage", handleStorage);
  window.addEventListener(THEME_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(THEME_EVENT, onStoreChange);
  };
}

function applyTheme(theme: Theme, autoTheme: ResolvedTheme) {
  const resolved = theme === "auto" ? autoTheme : theme;
  const root = document.documentElement;

  root.classList.toggle("dark", resolved === "dark");
  root.dataset.theme = theme;

  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  meta?.setAttribute("content", resolved === "dark" ? "#101914" : "#f3f0e6");
}

export function useTheme() {
  const theme = useSyncExternalStore<Theme>(subscribe, getStoredTheme, () => "auto");
  const [autoTheme, setAutoTheme] = useState<ResolvedTheme>(() => getAutoTheme());
  const resolvedTheme = theme === "auto" ? autoTheme : theme;

  useEffect(() => {
    applyTheme(theme, autoTheme);

    if (theme !== "auto") return;
    const refresh = () => setAutoTheme(getAutoTheme());
    function handleStorage(event: StorageEvent) {
      if (event.key === THEME_HOURS_KEY || event.key === null) refresh();
    }
    let boundaryTimer: number | undefined;
    const schedule = () => {
      const now = new Date();
      const nextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 20;
      boundaryTimer = window.setTimeout(() => {
        refresh();
        schedule();
      }, Math.max(1000, nextMinute));
    };
    refresh();
    const interval = window.setInterval(refresh, 60_000);
    schedule();
    window.addEventListener("focus", refresh);
    window.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("storage", handleStorage);
    return () => {
      if (interval) window.clearInterval(interval);
      if (boundaryTimer) window.clearTimeout(boundaryTimer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("storage", handleStorage);
    };
  }, [theme, autoTheme]);

  function setTheme(newTheme: Theme) {
    try {
      window.localStorage.setItem(STORAGE_KEY, newTheme);
    } catch {
      // The active page can still switch themes when storage is unavailable.
    }
    applyTheme(newTheme, getAutoTheme());
    setAutoTheme(getAutoTheme());
    window.dispatchEvent(new Event(THEME_EVENT));
  }

  function setThemeHours(hours: ThemeHours) {
    setAutoTheme(resolveAutoTheme(new Date(), hours));
  }

  return { theme, resolvedTheme, setTheme, setThemeHours };
}
