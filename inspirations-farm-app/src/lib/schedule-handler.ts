import type { NextRequest } from "next/server";
import { isValidCalendarDate } from "@/lib/write-contract";

export type ScheduleAdapter = (path: string, init: { method: string; body?: unknown; signal?: AbortSignal }) => Promise<Response>;

export interface ScheduleRouteDeps {
  guard: (request: NextRequest) => Response | null;
  enabled?: boolean;
  writeEnabled?: boolean;
  adapter?: ScheduleAdapter;
  budgetMs?: number;
}

const MAX_BODY = 32768;

export function scheduleDisabledResponse() {
  return Response.json({ ok: false, code: "EXTRAS_DISABLED" }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
}
export function scheduleUnconfiguredResponse() {
  return Response.json({ ok: false, code: "EXTRAS_UNCONFIGURED" }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
}

function json(status: number, body: unknown) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function validDate(value: string | null): value is string {
  if (!value || !isValidCalendarDate(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2099;
}

export function envScheduleEnabled(): boolean {
  return process.env.FARM_SCHEDULE_ENABLED === "1";
}

export function scheduleWriteEnabledFromEnv(): boolean {
  return envScheduleEnabled() && process.env.FARM_SCHEDULE_WRITE_ENABLED !== "0";
}

export function envScheduleAdapter(): ScheduleAdapter | undefined {
  if (!envScheduleEnabled()) return undefined;
  const baseUrl = process.env.FARM_CORE_BASE_URL;
  const readToken = process.env.FARM_CORE_READ_TOKEN;
  const writeToken = process.env.FARM_CORE_WRITE_TOKEN;
  if (!baseUrl || !readToken) return undefined;
  const base = baseUrl.replace(/\/+$/, "");
  return async (path, init) => {
    const url = `${base}${path.replace(/^\/api\//, "/v1/")}`;
    const write = init.method !== "GET" && !path.endsWith("/preview");
    const token = write ? writeToken : readToken;
    if (!token) throw new Error("unconfigured");
    return fetch(url, {
      method: init.method,
      headers: {
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        Authorization: `Bearer ${token}`,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
      redirect: "error",
      cache: "no-store",
    });
  };
}

async function readBody(request: NextRequest): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY) throw Object.assign(new Error("too_large"), { status: 413 });
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY) throw Object.assign(new Error("too_large"), { status: 413 });
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("invalid_json"), { status: 400 });
  }
}

async function forward(adapter: ScheduleAdapter, path: string, method: string, body: unknown, signal?: AbortSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("unavailable")), { once: true });
  });
  try {
    if (signal?.aborted) throw new Error("unavailable");
    const res = await Promise.race([adapter(path, { method, body, signal: controller.signal }), aborted]);
    const text = await Promise.race([res.text(), aborted]);
    if (new TextEncoder().encode(text).length > 131072) throw new Error("unavailable");
    let data: unknown = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
    if (res.status === 200) return json(200, data);
    if (res.status === 400) return json(400, { ok: false, code: (data as { code?: string }).code ?? "INVALID_INPUT" });
    if (res.status === 409) return json(409, { ok: false, code: (data as { code?: string }).code ?? "CONFLICT" });
    if (res.status === 404) return json(404, { ...(data as Record<string, unknown>), ok: false });
    return json(503, { ok: false, code: "EXTRAS_UNAVAILABLE" });
  } catch {
    return json(503, { ok: false, code: "EXTRAS_UNAVAILABLE" });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function handleScheduleRead(request: NextRequest, deps: ScheduleRouteDeps): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;
  const enabled = deps.enabled ?? envScheduleEnabled();
  if (!enabled) return scheduleDisabledResponse();
  const adapter = deps.adapter ?? envScheduleAdapter();
  if (!adapter) return scheduleUnconfiguredResponse();
  const date = request.nextUrl.searchParams.get("date");
  if (request.nextUrl.searchParams.getAll("date").length !== 1 || !validDate(date)) {
    return json(400, { ok: false, code: "INVALID_DATE" });
  }
  return forward(adapter, `/api/schedule-rules?date=${encodeURIComponent(date)}`, "GET", undefined, request.signal);
}

export async function handleSchedulePreview(request: NextRequest, deps: ScheduleRouteDeps): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;
  const enabled = deps.enabled ?? envScheduleEnabled();
  if (!enabled) return scheduleDisabledResponse();
  const adapter = deps.adapter ?? envScheduleAdapter();
  if (!adapter) return scheduleUnconfiguredResponse();
  let body: unknown;
  try {
    body = await readBody(request);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 400;
    return json(status, { ok: false, code: status === 413 ? "BODY_TOO_LARGE" : "INVALID_BODY" });
  }
  return forward(adapter, "/api/schedule-rules/preview", "POST", body, request.signal);
}

export async function handleScheduleWrite(request: NextRequest, deps: ScheduleRouteDeps, ruleId?: string): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;
  const enabled = deps.enabled ?? envScheduleEnabled();
  if (!enabled) return scheduleDisabledResponse();
  const adapter = deps.adapter ?? envScheduleAdapter();
  if (!adapter) return scheduleUnconfiguredResponse();
  if (deps.writeEnabled === false) {
    return json(503, { ok: false, code: "SCHEDULE_WRITE_DISABLED" });
  }
  let body: unknown;
  try {
    body = await readBody(request);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 400;
    return json(status, { ok: false, code: status === 413 ? "BODY_TOO_LARGE" : "INVALID_BODY" });
  }
  if (ruleId !== undefined) {
    if (!body || typeof body !== "object" || (body as { ruleId?: unknown }).ruleId !== ruleId) {
      return json(400, { ok: false, code: "RULE_MISMATCH" });
    }
    return forward(adapter, `/api/schedule-rules/${encodeURIComponent(ruleId)}/exceptions`, "POST", body, request.signal);
  }
  return forward(adapter, "/api/schedule-rules", "POST", body, request.signal);
}

export async function handleScheduleOperation(request: NextRequest, deps: ScheduleRouteDeps, operationId: string): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;
  const enabled = deps.enabled ?? envScheduleEnabled();
  if (!enabled) return scheduleDisabledResponse();
  const adapter = deps.adapter ?? envScheduleAdapter();
  if (!adapter) return scheduleUnconfiguredResponse();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(operationId)) {
    return json(400, { ok: false, code: "INVALID_OPERATION_ID" });
  }
  return forward(adapter, `/api/schedule-operations/${encodeURIComponent(operationId)}`, "GET", undefined, request.signal);
}
