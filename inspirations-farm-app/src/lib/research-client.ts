import {
  validateResearchCommand,
  validateResearchDetail,
  validateResearchObjects,
  validateResearchPage,
  validateResearchPreferences,
  validateResearchReceipt,
  type ResearchCommand,
  type ResearchDetail,
  type ResearchObjects,
  type ResearchPage,
  type ResearchPreferences,
  type ResearchReceipt,
} from "./research-contract";

const MAX_BYTES = 524288;

export class ResearchRequestError extends Error {
  status: number;
  code: string;
  constructor(status: number, code = "RESEARCH_UNAVAILABLE") {
    super(code);
    this.name = "ResearchRequestError";
    this.status = status;
    this.code = code;
  }
}

type FetchOptions = {
  request: (url: string, init?: RequestInit) => Promise<Response>;
  signal: AbortSignal;
  budgetMs?: number;
};

async function readBounded(response: Response, signal: AbortSignal, budgetMs: number): Promise<unknown> {
  if (!response.body) throw new ResearchRequestError(response.status, "RESEARCH_UNAVAILABLE");
  if (signal.aborted) {
    void response.body.cancel().catch(() => {});
    throw new ResearchRequestError(0, "RESEARCH_UNAVAILABLE");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  const onAbort = () => controller.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const reader = response.body.getReader();
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => {
      void reader.cancel().catch(() => {});
      reject(new ResearchRequestError(0, "RESEARCH_UNAVAILABLE"));
    }, { once: true });
  });
  const work = async () => {
    const bytes = new Uint8Array(MAX_BYTES);
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (size + value.length > bytes.length) throw new ResearchRequestError(0, "RESEARCH_UNAVAILABLE");
        bytes.set(value, size);
        size += value.length;
      }
      if (signal.aborted || controller.signal.aborted) throw new ResearchRequestError(0, "RESEARCH_UNAVAILABLE");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
      return JSON.parse(text) as unknown;
    } catch (error) {
      if (error instanceof ResearchRequestError) throw error;
      throw new ResearchRequestError(0, "RESEARCH_UNAVAILABLE");
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // reader may already be released after cancel
      }
    }
  };
  try {
    return await Promise.race([work(), cancelled]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

async function readErrorCode(response: Response, signal: AbortSignal): Promise<string | null> {
  try {
    const chunk = await readBounded(response, signal, 500);
    const raw = chunk as { code?: unknown } | null;
    if (raw && typeof raw.code === "string" && /^[A-Z_]{1,64}$/.test(raw.code)) return raw.code;
  } catch {
    // body may be empty, oversized or already consumed
  }
  return null;
}

function statusError(status: number, code: string | null): ResearchRequestError {
  if (status === 404) return new ResearchRequestError(404, code ?? "NOT_FOUND");
  if (status === 409) return new ResearchRequestError(409, code ?? "CONFLICT");
  if (status === 400) return new ResearchRequestError(400, code ?? "INVALID_INPUT");
  return new ResearchRequestError(status, code ?? "RESEARCH_UNAVAILABLE");
}

async function requestWithBudget(opts: FetchOptions, url: string, init: RequestInit, budgetMs: number): Promise<Response> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, budgetMs);
  const onAbort = () => stop();
  opts.signal.addEventListener("abort", onAbort, { once: true });
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new ResearchRequestError(0, "RESEARCH_UNAVAILABLE")), { once: true });
  });
  try {
    if (opts.signal.aborted) throw new ResearchRequestError(0, "RESEARCH_UNAVAILABLE");
    return await Promise.race([
      opts.request(url, { ...init, signal: controller.signal, cache: "no-store" }),
      aborted,
    ]);
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onAbort);
  }
}

async function readValidated<T>(response: Response, opts: FetchOptions, validate: (x: unknown) => T, budget: number, verify?: (x: T) => void): Promise<T> {
  if (response.status !== 200) {
    const code = await readErrorCode(response, opts.signal);
    void response.body?.cancel().catch(() => {});
    throw statusError(response.status, code);
  }
  const raw = await readBounded(response, opts.signal, budget);
  try {
    const result = validate(raw);
    if (verify) verify(result);
    return result;
  } catch {
    throw new ResearchRequestError(503, "RESEARCH_UNAVAILABLE");
  }
}

export async function readResearchPage(url: string, opts: FetchOptions): Promise<ResearchPage> {
  const budget = Math.min(1500, opts.budgetMs ?? 1500);
  const res = await requestWithBudget(opts, url, {}, budget);
  return readValidated(res, opts, validateResearchPage, budget);
}

export async function readResearchDetail(url: string, opts: FetchOptions): Promise<ResearchDetail> {
  const budget = Math.min(1500, opts.budgetMs ?? 1500);
  const res = await requestWithBudget(opts, url, {}, budget);
  const parsed = new URL(url, "http://localhost");
  const parts = parsed.pathname.split("/").filter(Boolean);
  const wid = parts[parts.length - 1] ?? "";
  const requestedVid = parsed.searchParams.get("vid");
  const requestedIid = parsed.searchParams.get("iid");
  return readValidated(res, opts, validateResearchDetail, budget, (detail) => {
    if (detail.work.wid !== wid) throw new Error("detail_wid_mismatch");
    if (requestedVid !== null && detail.current.vid !== requestedVid) throw new Error("detail_vid_mismatch");
    if (requestedIid !== null && detail.card !== null && detail.card.iid !== requestedIid) throw new Error("detail_iid_mismatch");
  });
}

export async function readResearchPreferences(url: string, opts: FetchOptions): Promise<ResearchPreferences> {
  const budget = Math.min(1500, opts.budgetMs ?? 1500);
  const res = await requestWithBudget(opts, url, {}, budget);
  return readValidated(res, opts, validateResearchPreferences, budget);
}

export async function readResearchObjects(url: string, opts: FetchOptions): Promise<ResearchObjects> {
  const budget = Math.min(1500, opts.budgetMs ?? 1500);
  const res = await requestWithBudget(opts, url, {}, budget);
  return readValidated(res, opts, validateResearchObjects, budget);
}

export async function readResearchReceipt(url: string, opts: FetchOptions): Promise<ResearchReceipt> {
  const budget = Math.min(1500, opts.budgetMs ?? 1500);
  const res = await requestWithBudget(opts, url, {}, budget);
  const parsed = new URL(url, "http://localhost");
  const parts = parsed.pathname.split("/").filter(Boolean);
  const operationId = parts[parts.length - 1] ?? "";
  return readValidated(res, opts, validateResearchReceipt, budget, (receipt) => {
    if (receipt.operationId !== operationId) throw new Error("receipt_operation_mismatch");
  });
}

export async function postResearchCommand(
  url: string,
  body: ResearchCommand,
  opts: FetchOptions & { budgetMs?: number },
): Promise<{ status: number; receipt?: ResearchReceipt; code?: string }> {
  let validated: ResearchCommand;
  try {
    validated = validateResearchCommand(body);
  } catch {
    return { status: 400, code: "INVALID_INPUT" };
  }
  const budget = Math.min(3000, opts.budgetMs ?? 3000);
  const deadline = performance.now() + budget;
  const res = await requestWithBudget(
    opts,
    url,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(validated) },
    budget,
  );
  if (res.status === 200) {
    const raw = await readBounded(res, opts.signal, Math.max(1, budget - Math.max(0, performance.now() - (deadline - budget))));
    if (performance.now() > deadline) throw new ResearchRequestError(503, "RESEARCH_UNAVAILABLE");
    let receipt: ResearchReceipt;
    try {
      receipt = validateResearchReceipt(raw);
    } catch {
      throw new ResearchRequestError(503, "RESEARCH_UNAVAILABLE");
    }
    if (receipt.operationId !== body.operationId) throw new ResearchRequestError(503, "RESEARCH_UNAVAILABLE");
    if (receipt.target !== body.target) throw new ResearchRequestError(503, "RESEARCH_UNAVAILABLE");
    if (receipt.action !== body.action) throw new ResearchRequestError(503, "RESEARCH_UNAVAILABLE");
    if (receipt.revision !== body.expectedRevision + 1) throw new ResearchRequestError(503, "RESEARCH_UNAVAILABLE");
    return { status: 200, receipt };
  }
  let raw: unknown = {};
  try {
    raw = await readBounded(res, opts.signal, Math.max(1, budget - Math.max(0, performance.now() - (deadline - budget))));
  } catch {
    raw = {};
  }
  const code = (raw as { code?: unknown } | null)?.code;
  const text = typeof code === "string" ? code : undefined;
  if (res.status === 400 || res.status === 404 || res.status === 409 || res.status === 413) {
    return { status: res.status, code: text ?? (res.status === 413 ? "TOO_LARGE" : "CONFLICT") };
  }
  if (res.status === 503 && (text === "RESEARCH_WRITE_DISABLED" || text === "RESEARCH_DISABLED")) {
    return { status: res.status, code: text };
  }
  throw new ResearchRequestError(res.status, "RESEARCH_UNAVAILABLE");
}
