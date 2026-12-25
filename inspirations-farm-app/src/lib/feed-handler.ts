import type { NextRequest } from "next/server";
import { validateFeedDetail, validateFeedPage, validateFeedReceipt } from "./feed-contract";

export type FeedAdapter = (path: string, init: { method: string; body?: unknown; signal?: AbortSignal }) => Promise<Response>;

export interface FeedDeps {
  guard: (request: NextRequest) => Response | null;
  enabled?: boolean;
  writeEnabled?: boolean;
  adapter?: FeedAdapter;
  readTokenConfigured?: boolean;
  writeTokenConfigured?: boolean;
}

const MAX_BODY = 4096;

function json(status: number, body: unknown) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function feedEnabled(): boolean {
  return process.env.FARM_FEED_ENABLED === "1";
}

export function feedWriteEnabled(): boolean {
  return process.env.FARM_FEED_WRITE_ENABLED === "1";
}

export function envFeedAdapter(): FeedAdapter | undefined {
  if (!feedEnabled()) return undefined;
  const baseUrl = process.env.FARM_CORE_BASE_URL;
  const readToken = process.env.FARM_FEED_READ_TOKEN;
  if (!baseUrl || !readToken) return undefined;
  const writeToken = process.env.FARM_FEED_WRITE_TOKEN;
  const base = baseUrl.replace(/\/+$/, "");
  return async (path, init) => {
    const write = init.method !== "GET";
    const token = write ? writeToken : readToken;
    if (!token) throw new Error("unconfigured");
    return fetch(`${base}${path}`, {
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

type Target = { kind: "list" } | { kind: "detail"; itemId: string } | { kind: "receipt"; operationId: string };

function queryString(url: URL): string {
  const allowed = ["view", "group", "intent", "sort", "q", "city", "unknownCity", "due", "limit", "cursor", "snapshot"];
  const out = new URLSearchParams();
  for (const key of allowed) {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) throw new Error("invalid_input");
    if (values.length === 1) out.set(key, values[0]);
  }
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key)) throw new Error("invalid_input");
  }
  const view = out.get("view") ?? "brief";
  const views = ["brief", "all", "today", "saved", "later"];
  if (!views.includes(view)) throw new Error("invalid_input");
  if (view === "brief" && out.has("sort")) throw new Error("invalid_input");
  if (view !== "brief" && out.has("group")) throw new Error("invalid_input");
  for (const key of ["group", "intent", "sort", "due"]) {
    const value = out.get(key);
    if (value === null) continue;
    const allowed: Record<string, string[]> = {
      group: ["due", "changed", "fresh", "later"],
      intent: ["none", "interested", "investigate", "intend_apply", "not_now"],
      sort: ["recent", "deadline"],
      due: ["week", "future", "filled", "long", "unknown", "past"],
    };
    if (!allowed[key].includes(value)) throw new Error("invalid_input");
  }
  const limit = out.get("limit");
  if (limit !== null && (!/^[0-9]{1,2}$/.test(limit) || Number(limit) < 1 || Number(limit) > 20)) {
    throw new Error("invalid_input");
  }
  if (out.toString().length > 4096) throw new Error("too_large");
  return out.toString();
}

function validItemId(value: string): boolean {
  if (!/^[1-9][0-9]{0,18}$/.test(value)) return false;
  return value.length < 19 || (value.length === 19 && value <= "9223372036854775807");
}

async function forward(adapter: FeedAdapter, path: string, method: string, body: unknown, validate: (x: unknown) => unknown, signal?: AbortSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), method === "POST" ? 3000 : 1500);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("unavailable")), { once: true });
  });
  try {
    if (signal?.aborted) throw new Error("unavailable");
    const res = await Promise.race([adapter(path, { method, body, signal: controller.signal }), aborted]);
    const text = await Promise.race([res.text(), aborted]);
    if (new TextEncoder().encode(text).length > 131072) throw new Error("unavailable");
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("unavailable");
    }
    if (res.status === 200) return json(200, validate(data));
    if (res.status === 409) return json(409, { ok: false, code: (data as { code?: string }).code ?? "CONFLICT" });
    if (res.status === 404) return json(404, { ok: false, code: (data as { code?: string }).code ?? "NOT_FOUND" });
    if (res.status === 400) return json(400, { ok: false, code: (data as { code?: string }).code ?? "INVALID_INPUT" });
    return json(503, { ok: false, code: "FEED_UNAVAILABLE" });
  } catch {
    return json(503, { ok: false, code: "FEED_UNAVAILABLE" });
  } finally {
    clearTimeout(timer);
  }
}

export async function handleFeedRead(
  request: NextRequest,
  target: Target,
  deps: FeedDeps,
): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;
  const enabled = deps.enabled ?? feedEnabled();
  if (!enabled) return json(503, { ok: false, code: "FEED_DISABLED" });
  const adapter = deps.adapter ?? envFeedAdapter();
  if (!adapter) return json(503, { ok: false, code: "FEED_UNCONFIGURED" });
  if (target.kind === "list") {
    let query: string;
    try {
      query = queryString(request.nextUrl);
    } catch (error) {
      const code = (error as Error).message;
      return json(code === "too_large" ? 413 : 400, { ok: false, code: code === "too_large" ? "TOO_LARGE" : "INVALID_INPUT" });
    }
    return forward(adapter, `/v1/feed${query ? `?${query}` : ""}`, "GET", undefined, validateFeedPage, request.signal);
  }
  if (target.kind === "detail") {
    if (!validItemId(target.itemId)) return json(404, { ok: false, code: "ITEM_NOT_FOUND" });
    let search = "";
    try {
      search = queryString(request.nextUrl);
    } catch {
      return json(400, { ok: false, code: "INVALID_INPUT" });
    }
    return forward(adapter, `/v1/feed/${target.itemId}${search ? `?${search}` : ""}`, "GET", undefined, validateFeedDetail, request.signal);
  }
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(target.operationId)) return json(400, { ok: false, code: "INVALID_INPUT" });
  return forward(adapter, `/v1/feed/operations/${encodeURIComponent(target.operationId)}`, "GET", undefined, validateFeedReceipt, request.signal);
}

export async function handleFeedWrite(
  request: NextRequest,
  target: { kind: "state" | "positions"; itemId: string },
  deps: FeedDeps,
): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;
  const enabled = deps.enabled ?? feedEnabled();
  const writeEnabled = deps.writeEnabled ?? feedWriteEnabled();
  if (!enabled || !writeEnabled) return json(503, { ok: false, code: "FEED_DISABLED" });
  const adapter = deps.adapter ?? envFeedAdapter();
  if (!adapter) return json(503, { ok: false, code: "FEED_UNCONFIGURED" });
  if (!validItemId(target.itemId)) return json(404, { ok: false, code: "ITEM_NOT_FOUND" });
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY) return json(413, { ok: false, code: "TOO_LARGE" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { ok: false, code: "INVALID_INPUT" });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { ok: false, code: "INVALID_INPUT" });
  const action = (body as { action?: unknown }).action;
  if (target.kind === "positions" && action !== "position") return json(400, { ok: false, code: "INVALID_INPUT" });
  if (target.kind === "state" && !["save", "read", "intent", "position"].includes(action as string)) {
    return json(400, { ok: false, code: "INVALID_INPUT" });
  }
  return forward(adapter, `/v1/feed/${target.itemId}/${target.kind}`, "POST", body, (data) => validateFeedReceipt(data), request.signal);
}
