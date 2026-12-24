export interface SlotTime {
  key: string;
  start: number;
  end: number | null;
}

export type AgendaSelection =
  | { kind: "current" | "overlap"; items: SlotTime[] }
  | { kind: "upcoming"; items: SlotTime[]; minutes: number };

export function selectAgenda(now: number, slots: readonly SlotTime[]): AgendaSelection | null {
  const current = slots.filter((s) => s.start <= now && now < (s.end ?? s.start + 60_000));
  if (current.length) return { kind: current.length > 1 ? "overlap" : "current", items: current };
  const upcoming = slots.filter((s) => s.start > now && s.start - now <= 30 * 60_000);
  if (!upcoming.length) return null;
  const first = Math.min(...upcoming.map((s) => s.start));
  return {
    kind: "upcoming",
    items: upcoming.filter((s) => s.start === first),
    minutes: Math.ceil((first - now) / 60_000),
  };
}
