import type { NextRequest } from "next/server";
import {
  validateResearchCommand,
  validateResearchDetail,
  validateResearchObjects,
  validateResearchPage,
  validateResearchPreferences,
  validateResearchReceipt,
  type ResearchCommand,
} from "./research-contract";

export type ResearchAdapter = (path: string, init: { method: string; body?: unknown; signal?: AbortSignal }) => Promise<Response>;

export interface ResearchDeps {
  guard: (request: NextRequest) => Response | null;
  enabled?: boolean;
  writeEnabled?: boolean;
  adapter?: ResearchAdapter;
  budgetMs?: number;
}

export type ResearchTarget =
  | { kind: "page" }
  | { kind: "detail"; wid: string }
  | { kind: "preferences" }
  | { kind: "objects" }
  | { kind: "commands" }
  | { kind: "receipt"; operationId: string };

const MAX_BODY = 65536;
const MAX_RESPONSE = 524288;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function researchEnabled(): boolean {
  return process.env.FARM_RESEARCH_ENABLED === "1";
}

export function researchWriteEnabled(): boolean {
  return process.env.FARM_RESEARCH_WRITE_ENABLED === "1";
}

export function envResearchAdapter(): ResearchAdapter | undefined {
  if (!researchEnabled()) return undefined;
  const baseUrl = process.env.FARM_CORE_BASE_URL;
  const readToken = process.env.FARM_RESEARCH_READ_TOKEN;
  if (!baseUrl || !readToken) return undefined;
  const writeToken = process.env.FARM_RESEARCH_WRITE_TOKEN;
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

const PAGE_QUERY_KEYS = ["view", "oid", "limit", "cursor"];

function pageQuery(url: URL): string {
  const out = new URLSearchParams();
  for (const key of PAGE_QUERY_KEYS) {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) throw new Error("invalid_input");
    if (values.length === 1) out.set(key, values[0]);
  }
  for (const key of url.searchParams.keys()) {
    if (!PAGE_QUERY_KEYS.includes(key)) throw new Error("invalid_input");
  }
  const view = out.get("view") ?? "brief";
  const views = ["brief", "active", "later", "saved", "linked"];
  if (!views.includes(view)) throw new Error("invalid_input");
  if (view === "linked") {
    if (!out.has("oid") || !UUID.test(out.get("oid") ?? "")) throw new Error("invalid_input");
  } else if (out.has("oid")) {
    throw new Error("invalid_input");
  }
  const limit = out.get("limit");
  if (limit !== null && (!/^[0-9]{1,2}$/.test(limit) || Number(limit) < 1 || Number(limit) > 30)) {
    throw new Error("invalid_input");
  }
  if (out.toString().length > 4096) throw new Error("too_large");
  return out.toString();
}

function detailQuery(url: URL): string {
  const allowed = ["vid", "iid", "snapshot"];
  const out = new URLSearchParams();
  for (const key of allowed) {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) throw new Error("invalid_input");
    if (values.length === 1) {
      const value = values[0];
      if (value.length === 0 || value.length > 512) throw new Error("invalid_input");
      out.set(key, value);
    }
  }
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key)) throw new Error("invalid_input");
  }
  return out.toString();
}

async function readBoundedText(res: Response, budgetMs: number, signal: AbortSignal, limit = MAX_RESPONSE): Promise<string> {
  if (!res.body) throw new Error("unavailable");
  if (signal.aborted) {
    void res.body.cancel().catch(() => {});
    throw new Error("unavailable");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  const onAbort = () => controller.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const reader = res.body.getReader();
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => {
      void reader.cancel().catch(() => {});
      reject(new Error("unavailable"));
    }, { once: true });
  });
  const work = async () => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new Error("unavailable");
        chunks.push(value);
      }
      const merged = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(merged);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // reader could already be released after cancel
      }
    }
  };
  try {
    return await Promise.race([work(), stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

function statusFromUpstream(status: number, data: unknown): Response {
  const code = (data as { code?: unknown } | null)?.code;
  const safeCode = typeof code === "string" && /^[A-Z_]{1,64}$/.test(code) ? code : undefined;
  if (status === 409) return json(409, { ok: false, code: safeCode ?? "CONFLICT" });
  if (status === 404) return json(404, { ok: false, code: safeCode ?? "NOT_FOUND" });
  if (status === 400) return json(400, { ok: false, code: safeCode ?? "INVALID_INPUT" });
  if (status === 413) return json(413, { ok: false, code: "TOO_LARGE" });
  return json(503, { ok: false, code: "RESEARCH_UNAVAILABLE" });
}

async function forward<T>(
  adapter: ResearchAdapter,
  path: string,
  method: string,
  validate: (x: unknown) => T,
  opts: { signal?: AbortSignal; budgetMs?: number; body?: unknown },
  verify?: (result: T) => void,
): Promise<Response> {
  const controller = new AbortController();
  const budget = opts.budgetMs ?? (method === "POST" ? 3000 : 1500);
  const timer = setTimeout(() => controller.abort(), budget);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("unavailable")), { once: true });
  });
  const onSignal = () => controller.abort();
  if (opts.signal) opts.signal.addEventListener("abort", onSignal, { once: true });
  try {
    if (opts.signal?.aborted) throw new Error("unavailable");
    const res = await Promise.race([
      adapter(path, { method, body: opts.body, signal: controller.signal }),
      aborted,
    ]);
    if (res.status !== 200) {
      if (res.status === 301 || res.status === 302 || res.status === 307 || res.status === 308) {
        void res.body?.cancel().catch(() => {});
        return json(503, { ok: false, code: "RESEARCH_UNAVAILABLE" });
      }
      let data: unknown = null;
      try {
        const text = await Promise.race([readBoundedText(res, 512, controller.signal, 4096), aborted]);
        data = JSON.parse(text);
      } catch {
        data = null;
      }
      return statusFromUpstream(res.status, data);
    }
    const text = await Promise.race([readBoundedText(res, budget, controller.signal), aborted]);
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return json(503, { ok: false, code: "RESEARCH_UNAVAILABLE" });
    }
    let result: T;
    try {
      result = validate(data);
      if (verify) verify(result);
    } catch {
      return json(503, { ok: false, code: "RESEARCH_UNAVAILABLE" });
    }
    return json(200, result);
  } catch {
    return json(503, { ok: false, code: "RESEARCH_UNAVAILABLE" });
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener("abort", onSignal);
  }
}

export async function handleResearch(
  request: NextRequest,
  target: ResearchTarget,
  deps: ResearchDeps,
): Promise<Response> {
  const denied = deps.guard(request);
  if (denied) return denied;
  const enabled = deps.enabled ?? researchEnabled();
  if (!enabled) return json(503, { ok: false, code: "RESEARCH_DISABLED" });
  const adapter = deps.adapter ?? envResearchAdapter();
  if (!adapter) return json(503, { ok: false, code: "RESEARCH_UNCONFIGURED" });

  if (target.kind === "page") {
    let query: string;
    try {
      query = pageQuery(request.nextUrl);
    } catch (error) {
      const code = (error as Error).message;
      return json(code === "too_large" ? 413 : 400, { ok: false, code: code === "too_large" ? "TOO_LARGE" : "INVALID_INPUT" });
    }
    return forward(adapter, `/v1/research${query ? `?${query}` : ""}`, "GET", validateResearchPage, {
      signal: request.signal,
      budgetMs: deps.budgetMs,
    });
  }
  if (target.kind === "detail") {
    if (!UUID.test(target.wid)) return json(404, { ok: false, code: "NOT_FOUND" });
    let query: string;
    try {
      query = detailQuery(request.nextUrl);
    } catch {
      return json(400, { ok: false, code: "INVALID_INPUT" });
    }
    const params = new URLSearchParams(query);
    const requestedVid = params.get("vid");
    const requestedIid = params.get("iid");
    return forward(adapter, `/v1/research/works/${target.wid}${query ? `?${query}` : ""}`, "GET", validateResearchDetail, {
      signal: request.signal,
      budgetMs: deps.budgetMs,
    }, (detail) => {
      if (detail.work.wid !== target.wid) throw new Error("detail_wid_mismatch");
      if (requestedVid !== null && detail.current.vid !== requestedVid) throw new Error("detail_vid_mismatch");
      if (requestedIid !== null && detail.card !== null && detail.card.iid !== requestedIid) {
        throw new Error("detail_iid_mismatch");
      }
    });
  }
  if (target.kind === "preferences") {
    if (request.nextUrl.search) return json(400, { ok: false, code: "INVALID_INPUT" });
    return forward(adapter, "/v1/research/preferences", "GET", validateResearchPreferences, {
      signal: request.signal,
      budgetMs: deps.budgetMs,
    });
  }
  if (target.kind === "objects") {
    let query = "";
    try {
      const keys = [...request.nextUrl.searchParams.keys()];
      if (keys.some((key) => key !== "cursor")) return json(400, { ok: false, code: "INVALID_INPUT" });
      const values = request.nextUrl.searchParams.getAll("cursor");
      if (values.length > 1) return json(400, { ok: false, code: "INVALID_INPUT" });
      if (values.length === 1) query = `?${new URLSearchParams({ cursor: values[0] }).toString()}`;
    } catch {
      return json(400, { ok: false, code: "INVALID_INPUT" });
    }
    return forward(adapter, `/v1/research/objects${query}`, "GET", validateResearchObjects, {
      signal: request.signal,
      budgetMs: deps.budgetMs,
    });
  }
  if (target.kind === "receipt") {
    if (!UUID.test(target.operationId)) return json(400, { ok: false, code: "INVALID_INPUT" });
    if (request.nextUrl.search) return json(400, { ok: false, code: "INVALID_INPUT" });
    return forward(adapter, `/v1/research/operations/${target.operationId}`, "GET", validateResearchReceipt, {
      signal: request.signal,
      budgetMs: deps.budgetMs,
    }, (receipt) => {
      if (receipt.operationId !== target.operationId) throw new Error("receipt_operation_mismatch");
    });
  }
  // commands
  const writeEnabled = deps.writeEnabled ?? researchWriteEnabled();
  if (!writeEnabled) return json(503, { ok: false, code: "RESEARCH_WRITE_DISABLED" });
  if (request.nextUrl.search) return json(400, { ok: false, code: "INVALID_INPUT" });
  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader === null || !/^[0-9]{1,6}$/.test(lengthHeader)) return json(400, { ok: false, code: "INVALID_INPUT" });
  const length = Number(lengthHeader);
  if (length > MAX_BODY) return json(413, { ok: false, code: "TOO_LARGE" });
  let text: string;
  try {
    text = await request.text();
  } catch {
    return json(400, { ok: false, code: "INVALID_INPUT" });
  }
  if (new TextEncoder().encode(text).length > MAX_BODY) return json(413, { ok: false, code: "TOO_LARGE" });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return json(400, { ok: false, code: "INVALID_INPUT" });
  }
  let command: ResearchCommand;
  try {
    command = validateResearchCommand(parsed);
  } catch {
    return json(400, { ok: false, code: "INVALID_INPUT" });
  }
  return forward(adapter, "/v1/research/commands", "POST", validateResearchReceipt, {
    signal: request.signal,
    budgetMs: deps.budgetMs,
    body: command,
  }, (receipt) => {
    if (receipt.operationId !== command.operationId) throw new Error("receipt_operation_mismatch");
    if (receipt.target !== command.target) throw new Error("receipt_target_mismatch");
    if (receipt.action !== command.action) throw new Error("receipt_action_mismatch");
    if (receipt.revision !== command.expectedRevision + 1) throw new Error("receipt_revision_mismatch");
  });
}
