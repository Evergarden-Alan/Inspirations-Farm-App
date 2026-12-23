import { getLogicalBeijingDateString } from "./beijing-time";

/**
 * The next Beijing 04:00 boundary at which the logical day changes.
 * Logical day D starts at D 04:00 +08 (D-1 20:00Z); the next starts at D 20:00Z.
 */
export function getNextLogicalDayBoundary(now: Date = new Date()): Date {
  const logical = getLogicalBeijingDateString(now);
  const [year, month, day] = logical.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 20, 0, 0, 0));
}

/** True when the current logical date is after the page's viewDate. */
export function isNewLogicalDay(viewDate: string, now: Date = new Date()): boolean {
  return getLogicalBeijingDateString(now) > viewDate;
}
