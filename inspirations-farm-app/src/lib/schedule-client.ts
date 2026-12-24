import { validateToday, type TodayExtras } from "./today-contract";

export interface ScheduleRule {
  ruleId: string;
  name: string;
  timezone: "Asia/Shanghai";
  effectiveFrom: string;
  effectiveUntil: string | null;
  weekdays: number[];
  enabled: boolean;
  slots: Array<{ slotId: string; title: string; start: string; end: string | null; endDayOffset: 0 | 1 }>;
}

export interface ScheduleManagement {
  date: string;
  revision: string;
  rules: Array<ScheduleRule & { ruleVersion?: number }>;
  exceptions: Array<{ ruleId: string; localStartDate: string; slotId: string; action: string; title?: string | null }>;
}

type RequestOptions = {
  request: (url: string, init?: RequestInit) => Promise<Response>;
  signal: AbortSignal;
  budgetMs?: number;
};

const MAX_BYTES = 131072;

async function readJson<T>(res: Response, signal: AbortSignal, budgetMs: number, validate: (value: unknown) => T): Promise<T> {
  if (res.status !== 200 || !res.body || signal.aborted) {
    void res.body?.cancel().catch(() => {});
    throw new Error("unavailable");
  }
  const reader = res.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  const deadline = performance.now() + budgetMs;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) throw new Error("unavailable");
      bytes.set(value, size);
      size += value.length;
    }
    if (signal.aborted || performance.now() > deadline) throw new Error("unavailable");
    return validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))));
  } catch {
    throw new Error("unavailable");
  } finally {
    reader.releaseLock();
  }
}

export async function readScheduleManagement(target: string, opts: RequestOptions): Promise<ScheduleManagement> {
  const res = await opts.request(`/api/schedule-rules?date=${encodeURIComponent(target)}`, { signal: opts.signal });
  return readJson(res, opts.signal, Math.min(1500, opts.budgetMs ?? 1500), (raw) => {
    const value = raw as ScheduleManagement;
    if (!value || typeof value !== "object" || value.date !== target || typeof value.revision !== "string") {
      throw new Error("unavailable");
    }
    return value;
  });
}

export async function postScheduleCommand(
  path: string,
  body: unknown,
  opts: RequestOptions,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await opts.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

export async function getScheduleOperation(
  operationId: string,
  opts: RequestOptions,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await opts.request(`/api/schedule-operations/${encodeURIComponent(operationId)}`, { signal: opts.signal });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

export type { TodayExtras };
export { validateToday };
