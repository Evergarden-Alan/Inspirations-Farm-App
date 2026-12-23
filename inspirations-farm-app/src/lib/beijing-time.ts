/**
 * Beijing-time-aware date utilities.
 * All date strings generated here use Asia/Shanghai (UTC+8),
 * regardless of where the server or browser is located.
 */

const TZ = "Asia/Shanghai";
const LOCALE = "en-CA"; // en-CA defaults to YYYY-MM-DD format

const dateFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const timeFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TZ,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** Returns today's date in Beijing time as YYYY-MM-DD */
export function getBeijingDateString(): string {
  return dateFormatter.format(new Date());
}

/** A logical day starts at 04:00 Beijing time and ends at the next 04:00.
 *  Asia/Shanghai is a fixed UTC+8 offset with no DST, so subtracting exactly
 *  four hours maps the 00:00–03:59 night window to the previous calendar date. */
const DAY_START_OFFSET_MS = 4 * 3_600_000;

/**
 * Returns the logical day currently in effect (YYYY-MM-DD, Beijing time):
 * the journal date the app reads and writes. Between midnight and 04:00
 * this is still the previous calendar date. Accepts an injected Date so
 * callers (and tests) can pin the moment.
 */
export function getLogicalBeijingDateString(now: Date = new Date()): string {
  return formatBeijingDate(new Date(now.getTime() - DAY_START_OFFSET_MS));
}

/** Returns Beijing datetime as YYYY-MM-DD HH:mm:ss (accepts injected Date) */
export function getBeijingDateTimeString(now: Date = new Date()): string {
  const date = dateFormatter.format(now);
  const time = timeFormatter.format(now);
  return `${date} ${time}`;
}

/** Returns Beijing timestamp for filenames: YYYY-MM-DD-HHmmss */
export function getBeijingTimestamp(now: Date = new Date()): string {
  const dt = getBeijingDateTimeString(now);
  return dt.replace(" ", "-").replace(/:/g, "");
}

/** Format any Date as a compact Beijing timestamp YYYYMMDDHHmmss (the Obsidian
 *  attachment-naming convention, e.g. "Pasted image 20260913221301.png").
 *  Accepts an injected Date so callers (and tests) can pin the moment. */
export function formatBeijingCompactTimestamp(d: Date): string {
  return `${dateFormatter.format(d)} ${timeFormatter.format(d)}`.replace(
    /\D/g,
    ""
  );
}

/**
 * Format a Date as YYYY-MM-DD in the Asia/Shanghai timezone.
 */
export function formatBeijingDate(d: Date): string {
  return dateFormatter.format(d);
}
