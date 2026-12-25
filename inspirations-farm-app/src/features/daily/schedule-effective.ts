export function nextShanghaiDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

export function defaultRuleEffectiveDate(input: {
  today: string;
  ruleEffectiveFrom: string;
  hasStartedToday: boolean;
}): string {
  const { today, ruleEffectiveFrom, hasStartedToday } = input;
  if (ruleEffectiveFrom > today) return ruleEffectiveFrom;
  if (hasStartedToday) return nextShanghaiDay(today);
  return today;
}

export function defaultDisableEffectiveDate(input: {
  today: string;
  hasStartedToday: boolean;
}): string {
  return input.hasStartedToday ? nextShanghaiDay(input.today) : input.today;
}

export function suggestionAfterStarted(selected: string, today: string): string {
  return nextShanghaiDay(selected > today ? selected : today);
}

export function hasStartedSlotToday(
  slots: ReadonlyArray<{ startsAt: string }>,
  today: string,
  nowMs: number,
): boolean {
  return slots.some((slot) => slot.startsAt.slice(0, 10) === today && Date.parse(slot.startsAt) <= nowMs);
}
