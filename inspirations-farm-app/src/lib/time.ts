/**
 * Calculate a human-readable "survival duration" label from a past date to now.
 *
 * Examples:
 *   "存活: 5分钟"   (less than 1 hour)
 *   "存活: 2小时"   (less than 1 day)
 *   "存活: 3天 5小时"
 */

/**
 * Parse a Beijing-time datetime string into a real Date object.
 * Accepts:
 *   "2026-06-19 12:20:18"     (from frontmatter `create` field)
 *   "2026-06-19-122018"       (from inspiration filename/id)
 * Both are treated as Asia/Shanghai (UTC+8).
 */
export function parseBeijingTime(raw: string): Date {
  // Normalize: replace first space with "T", strip extra dashes in time part,
  // then append +08:00 timezone offset.
  let s = raw.trim();

  // Guard: return epoch if empty/invalid to avoid NaN in time calculations
  if (!s) return new Date(0);

  // "2026-06-19 12:20:18" → "2026-06-19T12:20:18"
  // "2026-06-19-122018"  → "2026-06-19T12:20:18"
  if (s.length === 19 && s[10] === " ") {
    s = s.slice(0, 10) + "T" + s.slice(11);
  } else if (s.length === 17 && s[10] === "-") {
    s =
      s.slice(0, 10) +
      "T" +
      s.slice(11, 13) +
      ":" +
      s.slice(13, 15) +
      ":" +
      s.slice(15, 17);
  }

  // Validate real calendar date and time before constructing (reject 2026-02-30 etc.).
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return new Date(0);
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return new Date(0);
  }
  const calendarProbe = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarProbe.getUTCFullYear() !== year ||
    calendarProbe.getUTCMonth() !== month - 1 ||
    calendarProbe.getUTCDate() !== day
  ) {
    return new Date(0);
  }

  // Force Beijing timezone
  const date = new Date(s + "+08:00");

  // Fallback to epoch if parsing failed
  return isNaN(date.getTime()) ? new Date(0) : date;
}

/**
 * Returns a Tailwind text-color class based on how old the item is.
 * Older = more urgent visual emphasis.
 */
export function getSurvivalColor(createdAt: string): string {
  const created = parseBeijingTime(createdAt);
  const days = (Date.now() - created.getTime()) / 86_400_000;
  if (days >= 7) return "farm-age-old";
  if (days >= 3) return "farm-age-growing";
  return "farm-age-fresh";
}

export function getSurvivalLabel(createdAt: string): string {
  const created = parseBeijingTime(createdAt);
  const now = new Date();
  const diffMs = now.getTime() - created.getTime();

  if (diffMs <= 0) return "⏳ 刚刚";

  const minutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(diffMs / 86_400_000);

  if (minutes < 60) {
    return `⏳ ${minutes}分钟前`;
  }

  if (hours < 24) {
    return `⏳ ${hours}小时前`;
  }

  const remainHours = hours - days * 24;
  if (remainHours > 0) {
    return `⏳ ${days}天${remainHours}小时前`;
  }
  return `⏳ ${days}天前`;
}
