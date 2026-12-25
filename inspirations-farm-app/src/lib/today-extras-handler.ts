import type { NextRequest } from "next/server";
import { isValidCalendarDate } from "@/lib/write-contract";
import { readCoreToday } from "@/lib/core-client";

export type TodayExtrasRequest = (target: string, signal: AbortSignal) => Promise<Response>;

export interface TodayExtrasDeps {
  guard: (request: NextRequest) => Response | null;
  enabled?: boolean;
  request?: TodayExtrasRequest;
}

function json(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function validExtrasDate(value: string): boolean {
  if (!isValidCalendarDate(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2099;
}

export function todayExtrasEnabledFromEnv(): boolean {
  return (process.env.FARM_EXTRAS_ENABLED === "1" || process.env.FARM_SCHEDULE_ENABLED === "1")
    && Boolean(process.env.FARM_CORE_BASE_URL);
}

export function envTodayExtrasRequest(): TodayExtrasRequest | undefined {
  if (process.env.FARM_EXTRAS_ENABLED !== "1" && process.env.FARM_SCHEDULE_ENABLED !== "1") return undefined;
  const baseUrl = process.env.FARM_CORE_BASE_URL;
  const token = process.env.FARM_CORE_READ_TOKEN;
  if (!baseUrl || !token) return undefined;
  const base = baseUrl.replace(/\/+$/, "");
  return (target, signal) => {
    const query = new URLSearchParams({ date: target });
    return fetch(`${base}/v1/today/extras?${query.toString()}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal,
      redirect: "error",
      cache: "no-store",
    });
  };
}

export async function handleTodayExtras(
  request: NextRequest,
  deps: TodayExtrasDeps,
): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;

  const enabled = deps.enabled ?? todayExtrasEnabledFromEnv();
  if (!enabled) return json(503, { ok: false, code: "EXTRAS_DISABLED" });

  const requestAdapter = deps.request ?? envTodayExtrasRequest();
  if (!requestAdapter) return json(503, { ok: false, code: "EXTRAS_UNCONFIGURED" });

  const params = request.nextUrl.searchParams;
  const dates = params.getAll("date");
  if (dates.length !== 1 || params.size !== 1 || !validExtrasDate(dates[0])) {
    return json(400, { ok: false, code: "INVALID_DATE" });
  }
  const target = dates[0];
  try {
    const value = await readCoreToday(target, {
      request: requestAdapter,
      signal: request.signal ?? new AbortController().signal,
    });
    return json(200, value);
  } catch {
    return json(503, { ok: false, code: "EXTRAS_UNAVAILABLE" });
  }
}
