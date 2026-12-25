import { validateFeedDetail, validateFeedPage, type FeedDetail, type FeedPage } from "./feed-contract";

const MAX_BYTES = 131072;

async function readBounded(response: Response, signal: AbortSignal, budgetMs: number): Promise<unknown> {
  if (response.status !== 200 || !response.body || signal.aborted) {
    void response.body?.cancel().catch(() => {});
    throw new Error("unavailable");
  }
  const deadline = performance.now() + budgetMs;
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  const onAbort = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) throw new Error("unavailable");
      bytes.set(value, size);
      size += value.length;
    }
    if (signal.aborted || performance.now() > deadline) throw new Error("unavailable");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    throw new Error("unavailable");
  } finally {
    signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

type FetchOptions = {
  request: (url: string, init?: RequestInit) => Promise<Response>;
  signal: AbortSignal;
  budgetMs?: number;
};

export async function readFeedPage(url: string, opts: FetchOptions): Promise<FeedPage> {
  const res = await opts.request(url, { signal: opts.signal, cache: "no-store" });
  const raw = await readBounded(res, opts.signal, Math.min(1500, opts.budgetMs ?? 1500));
  return validateFeedPage(raw);
}

export async function readFeedDetail(url: string, opts: FetchOptions): Promise<FeedDetail> {
  const res = await opts.request(url, { signal: opts.signal, cache: "no-store" });
  const raw = await readBounded(res, opts.signal, Math.min(1500, opts.budgetMs ?? 1500));
  return validateFeedDetail(raw);
}

export async function postFeedCommand(
  url: string,
  body: { operationId: string; baseRevision: number; sourceRevision: number; action: string; value: unknown },
  opts: FetchOptions & { budgetMs?: number },
): Promise<Response> {
  return opts.request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: opts.signal,
    cache: "no-store",
  });
}
