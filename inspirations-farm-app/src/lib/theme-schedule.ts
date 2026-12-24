export interface ThemeHours {
  start: number;
  end: number;
}

export const THEME_HOURS_KEY = "farm:theme-hours:v1";
export const DEFAULT_THEME_HOURS: ThemeHours = { start: 18 * 60, end: 6 * 60 };

export function isDarkMinute(now: number, start: number, end: number): boolean {
  for (const value of [now, start, end]) {
    if (!Number.isInteger(value) || value < 0 || value > 1439) {
      throw new RangeError("Minute must be an integer between 0 and 1439");
    }
  }
  if (start === end) {
    throw new RangeError("Start and end minutes must differ");
  }
  return start < end ? start <= now && now < end : now >= start || now < end;
}

export function parseThemeHours(raw: string | null): ThemeHours {
  if (!raw) return { ...DEFAULT_THEME_HOURS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_THEME_HOURS };
    const start = (parsed as { start?: unknown }).start;
    const end = (parsed as { end?: unknown }).end;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start > 1439 ||
      end < 0 ||
      end > 1439 ||
      start === end
    ) {
      return { ...DEFAULT_THEME_HOURS };
    }
    return { start, end };
  } catch {
    return { ...DEFAULT_THEME_HOURS };
  }
}

export function serializeThemeHours(hours: ThemeHours): string {
  return JSON.stringify({ start: hours.start, end: hours.end });
}

export function fieldsToMinute(value: string): number | null {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

export function minuteToFields(value: number): string {
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
