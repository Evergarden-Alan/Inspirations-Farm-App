import { AsyncLocalStorage } from "node:async_hooks";

export type ReadErrorCategory =
  | "timeout"
  | "rate_limit"
  | "not_found"
  | "conflict"
  | "http_5xx"
  | "http_4xx"
  | "network"
  | "unknown";

export interface ReadSummary {
  operation: string;
  files: number;
  requests: number;
  durationMs: number;
  errors: Record<string, number>;
}

interface MetricsContext {
  requests: number;
  errors: Record<string, number>;
}

const storage = new AsyncLocalStorage<MetricsContext>();

export function classifyReadError(error: unknown): ReadErrorCategory {
  if (!error || typeof error !== "object") return "unknown";
  const candidate = error as { name?: string; status?: number; code?: string; message?: string };
  if (
    candidate.name === "TimeoutError" ||
    candidate.name === "AbortError" ||
    candidate.code === "ABORT_ERR" ||
    /timed? ?out/i.test(candidate.message ?? "")
  ) {
    return "timeout";
  }
  if (candidate.name === "GitHubRateLimitError" || candidate.status === 429) return "rate_limit";
  if (candidate.status === 404) return "not_found";
  if (candidate.status === 409) return "conflict";
  if (typeof candidate.status === "number" && candidate.status >= 500) return "http_5xx";
  if (typeof candidate.status === "number" && candidate.status >= 400) return "http_4xx";
  if (candidate.name === "TypeError" || candidate.name === "FetchError") return "network";
  return "unknown";
}

export function recordGitHubRequest(): void {
  const context = storage.getStore();
  if (context) context.requests += 1;
}

export function recordGitHubError(category: string): void {
  const context = storage.getStore();
  if (context) context.errors[category] = (context.errors[category] ?? 0) + 1;
}

export function formatReadSummary(summary: ReadSummary): string {
  return JSON.stringify({
    operation: summary.operation,
    files: summary.files,
    requests: summary.requests,
    durationMs: summary.durationMs,
    errors: summary.errors,
  });
}

export function logReadSummary(summary: ReadSummary): void {
  console.info("[read-summary]", formatReadSummary(summary));
}

export async function withReadMetrics<T>(
  operation: string,
  files: number,
  fn: () => Promise<T>,
): Promise<{ result: T; summary: ReadSummary }> {
  const context: MetricsContext = { requests: 0, errors: {} };
  const started = Date.now();
  const result = await storage.run(context, fn);
  return {
    result,
    summary: {
      operation,
      files,
      requests: context.requests,
      durationMs: Date.now() - started,
      errors: context.errors,
    },
  };
}
