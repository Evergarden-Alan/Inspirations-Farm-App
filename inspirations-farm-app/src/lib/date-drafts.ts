export function draftStorageKey(scope: string, date: string): string {
  return `farm_draft:${scope}:${date}`;
}

export function loadDateDraft(scope: string, date: string): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(draftStorageKey(scope, date)) ?? "";
  } catch {
    return "";
  }
}

export function saveDateDraft(scope: string, date: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    if (value) localStorage.setItem(draftStorageKey(scope, date), value);
    else localStorage.removeItem(draftStorageKey(scope, date));
  } catch {
    // Storage unavailable: keep in-memory draft only.
  }
}

export function clearDateDraft(scope: string, date: string): void {
  saveDateDraft(scope, date, "");
}
