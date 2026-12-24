import { getTodos } from "@/lib/data";
import { errorDaySnapshot, snapshotFromJournal, type DaySnapshot } from "./day-snapshot";
import { getRequestLogicalDate } from "./request-date";

export async function loadTodayWorkspace(
  date: string = getRequestLogicalDate(),
): Promise<{ date: string; daily: DaySnapshot }> {
  try {
    const todos = await getTodos(date);
    return { date, daily: snapshotFromJournal(date, todos) };
  } catch {
    return { date, daily: errorDaySnapshot(date, "read-failed") };
  }
}

export async function loadJottingsWorkspace(date: string = getRequestLogicalDate()) {
  const todos = await getTodos(date);
  return {
    notes: {
      notes: todos.notes ?? [],
      dailyExists: todos.exists,
    },
  };
}
