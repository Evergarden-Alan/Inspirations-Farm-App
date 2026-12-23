export interface DailyUpdatedDetail {
  sourceId: string;
  date: string;
  path: string;
  sha: string;
  content: string;
}

export interface InspirationUpdatedDetail {
  sourceId: string;
}

export const DAILY_UPDATED_EVENT = "daily:updated";
export const INSPIRATION_UPDATED_EVENT = "inspiration:updated";

export function createSourceId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `source-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
