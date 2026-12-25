import {
  validateFeedDetail,
  validateFeedPage,
  validateFeedReceipt,
  type FeedDetail,
  type FeedPage,
  type FeedReceipt,
} from "./feed-contract";

const MAX_BYTES = 131072;

export class FeedRequestError extends Error {
  status: number;
  code: string;
  constructor(status: number, code = "FEED_UNAVAILABLE") {
    super(code);
    this.name = "FeedRequestError";
    this.status = status;
    this.code = code;
  }
}

type ReadOptions = { signal: AbortSignal; budgetMs: number };

async function readAnyBounded(response: Response, opts: ReadOptions): Promise<unknown> {
  if (!response.body) throw new FeedRequestError(response.status, "FEED_UNAVAILABLE");
  if (opts.signal.aborted) {
    void response.body.cancel().catch(() => {});
    throw new FeedRequestError(0, "FEED_UNAVAILABLE");
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, opts.budgetMs);
  const onAbort = () => stop();
  opts.signal.addEventListener("abort", onAbort, { once: true });
  const reader = response.body.getReader();
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => {
        void reader.cancel().catch(() => {});
        reject(new FeedRequestError(0, "FEED_UNAVAILABLE"));
      },
      { once: true }
    );
  });
  const work = async () => {
    const bytes = new Uint8Array(MAX_BYTES);
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (size + value.length > bytes.length) throw new FeedRequestError(0, "FEED_UNAVAILABLE");
        bytes.set(value, size);
        size += value.length;
      }
      if (opts.signal.aborted || controller.signal.aborted) {
        throw new FeedRequestError(0, "FEED_UNAVAILABLE");
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
      return JSON.parse(text) as unknown;
    } catch (error) {
      if (error instanceof FeedRequestError) throw error;
      throw new FeedRequestError(0, "FEED_UNAVAILABLE");
    }
  };
  try {
    return await Promise.race([work(), cancelled]);
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {
      // The reader may already be released after cancellation.
    }
  }
}

type FetchOptions = {
  request: (url: string, init?: RequestInit) => Promise<Response>;
  signal: AbortSignal;
  budgetMs?: number;
};

function statusError(response: Response): FeedRequestError {
  if (response.status === 404) return new FeedRequestError(404, "ITEM_NOT_FOUND");
  if (response.status === 409) return new FeedRequestError(409, "SNAPSHOT_CHANGED");
  if (response.status === 400) return new FeedRequestError(400, "INVALID_INPUT");
  return new FeedRequestError(response.status, "FEED_UNAVAILABLE");
}

async function readValidated(
  response: Response,
  opts: ReadOptions,
  validate: (x: unknown) => unknown
): Promise<unknown> {
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    throw statusError(response);
  }
  const raw = await readAnyBounded(response, opts);
  try {
    return validate(raw);
  } catch {
    throw new FeedRequestError(response.status, "FEED_UNAVAILABLE");
  }
}

async function requestWithBudget(
  opts: FetchOptions,
  url: string,
  init: RequestInit,
  budgetMs: number
): Promise<Response> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, budgetMs);
  const onAbort = () => stop();
  opts.signal.addEventListener("abort", onAbort, { once: true });
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new FeedRequestError(0, "FEED_UNAVAILABLE")), { once: true });
  });
  try {
    if (opts.signal.aborted) throw new FeedRequestError(0, "FEED_UNAVAILABLE");
    const response = await Promise.race([
      opts.request(url, { ...init, signal: controller.signal, cache: "no-store" }),
      aborted,
    ]);
    return response;
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onAbort);
  }
}

export async function readFeedPage(url: string, opts: FetchOptions): Promise<FeedPage> {
  const budget = Math.min(1500, opts.budgetMs ?? 1500);
  const res = await requestWithBudget(opts, url, {}, budget);
  const raw = await readValidated(res, { signal: opts.signal, budgetMs: budget }, validateFeedPage);
  return raw as FeedPage;
}

export async function readFeedDetail(url: string, opts: FetchOptions): Promise<FeedDetail> {
  const budget = Math.min(1500, opts.budgetMs ?? 1500);
  const res = await requestWithBudget(opts, url, {}, budget);
  const raw = await readValidated(res, { signal: opts.signal, budgetMs: budget }, validateFeedDetail);
  return raw as FeedDetail;
}

export async function postFeedCommand(
  url: string,
  body: { operationId: string; baseRevision: number; sourceRevision: number; action: string; value: unknown },
  opts: FetchOptions & { budgetMs?: number }
): Promise<{ status: number; receipt?: FeedReceipt; code?: string }> {
  const budget = Math.min(3000, opts.budgetMs ?? 3000);
  const deadline = performance.now() + budget;
  const res = await requestWithBudget(
    opts,
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    budget
  );
  const remaining = Math.max(1, budget - Math.max(0, performance.now() - deadline + budget));
  if (res.status === 200) {
    const raw = await readAnyBounded(res, { signal: opts.signal, budgetMs: remaining });
    try {
      return { status: 200, receipt: validateFeedReceipt(raw) };
    } catch {
      throw new FeedRequestError(200, "FEED_UNAVAILABLE");
    }
  }
  let raw: unknown = {};
  try {
    raw = await readAnyBounded(res, { signal: opts.signal, budgetMs: remaining });
  } catch {
    raw = {};
  }
  if (res.status === 400 || res.status === 404 || res.status === 409) {
    const code = (raw as { code?: unknown } | null)?.code;
    return { status: res.status, code: typeof code === "string" ? code : "CONFLICT" };
  }
  throw new FeedRequestError(res.status, "FEED_UNAVAILABLE");
}
