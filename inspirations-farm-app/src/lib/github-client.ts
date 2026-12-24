/**
 * Low-level GitHub REST API client.
 *
 * Pure network concerns only: auth/config, the fetch wrapper, conflict-retry,
 * base64 codec, and the raw API response shapes. No business logic and no
 * markdown parsing — those live in github.ts (data service) and
 * markdown-utils.ts respectively.
 */

import { classifyReadError, recordGitHubError, recordGitHubRequest } from "./read-metrics";

const GITHUB_API = (process.env.GITHUB_API_BASE_URL ?? "https://api.github.com").replace(/\/+$/, "");
const DEFAULT_READ_TIMEOUT_MS = 10_000;
const MAX_READ_RETRIES = 2;

function readTimeoutMs(): number {
  const configured = Number(process.env.GITHUB_READ_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_READ_TIMEOUT_MS;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Read GitHub credentials + repo target from the environment. */
export function getConfig() {
  const pat = process.env.GITHUB_PAT;
  const owner = process.env.REPO_OWNER;
  const repo = process.env.REPO_NAME;

  if (!pat || !owner || !repo) {
    throw new Error(
      "Missing required environment variables: GITHUB_PAT, REPO_OWNER, REPO_NAME"
    );
  }

  const branch = process.env.REPO_BRANCH || "main";
  return { pat, owner, repo, branch };
}

export class GitHubApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

/** Error thrown when GitHub reports a conflict (HTTP 409). */
export class GitHubConflictError extends GitHubApiError {
  constructor(message: string) {
    super(message, 409);
    this.name = "GitHubConflictError";
  }
}

/** GitHub hourly quota exhausted (5000 req/h for PATs). GitHub signals this as
 *  403 + `x-ratelimit-remaining: 0` — indistinguishable from a real permission
 *  403 without checking the header. The `/rate_limit` endpoint itself is free. */
export class GitHubRateLimitError extends GitHubApiError {
  readonly resetAt: Date;

  constructor(resetAt: Date) {
    const hhmm = new Date(resetAt.getTime() + 8 * 3600_000)
      .toISOString()
      .slice(11, 16);
    super(`GitHub API 配额已耗尽（每小时 5000 次），约 ${hhmm}（北京时间）重置`, 403);
    this.name = "GitHubRateLimitError";
    this.resetAt = resetAt;
  }
}

function githubResponseError(res: Response): GitHubApiError {
  const safeMessage = `GitHub API error ${res.status}`;
  if (res.status === 409) return new GitHubConflictError(safeMessage);
  if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
    const resetSec = Number(res.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(resetSec) && resetSec > 0) {
      return new GitHubRateLimitError(new Date(resetSec * 1000));
    }
  }
  return new GitHubApiError(safeMessage, res.status);
}

export async function githubFetchFor<T = unknown>(
  creds: { pat: string },
  path: string,
  options: RequestInit = {}
): Promise<T> {
  return readRequestWithPat<T>(
    creds.pat,
    path,
    options,
    "application/vnd.github+json",
    (res) => res.json() as Promise<T>,
  );
}

async function readRequestWithPat<T>(
  pat: string,
  path: string,
  options: RequestInit,
  accept: string,
  parse: (res: Response) => Promise<T>,
): Promise<T> {
  const url = `${GITHUB_API}${path}`;
  const method = (options.method ?? "GET").toUpperCase();
  const canRetry = method === "GET" || method === "HEAD";
  const attempts = canRetry ? MAX_READ_RETRIES + 1 : 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (options.signal?.aborted) {
      const reason = options.signal.reason;
      throw reason instanceof Error ? reason : Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    }
    recordGitHubRequest();
    const timeoutSignal = AbortSignal.timeout(readTimeoutMs());
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    let res: Response;
    try {
      res = await fetch(url, {
        ...options,
        signal,
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${pat}`,
          Accept: accept,
          "X-GitHub-Api-Version": "2022-11-28",
          ...options.headers,
        },
      });
    } catch (error) {
      lastError = error;
      recordGitHubError(classifyReadError(error));
      if (options.signal?.aborted) throw error;
      if (canRetry && attempt < attempts - 1) {
        await sleep(150 * Math.pow(2, attempt));
        continue;
      }
      throw error;
    }

    if (res.ok) {
      try {
        return await parse(res);
      } catch (error) {
        const category = classifyReadError(error);
        recordGitHubError(category);
        if (canRetry && attempt < attempts - 1 && (category === "timeout" || category === "network")) {
          await sleep(150 * Math.pow(2, attempt));
          continue;
        }
        throw error;
      }
    }

    try {
      await res.body?.cancel();
    } catch {
      // Body already consumed/aborted; no content is logged.
    }
    const error = githubResponseError(res);
    recordGitHubError(classifyReadError(error));
    if (error instanceof GitHubRateLimitError || error instanceof GitHubConflictError) throw error;
    if (canRetry && attempt < attempts - 1 && (res.status >= 500 || res.status === 408 || res.status === 429)) {
      await sleep(150 * Math.pow(2, attempt));
      continue;
    }
    throw error;
  }

  throw lastError instanceof Error ? lastError : new Error("GitHub read failed");
}

/** Authorised fetch wrapper for the GitHub REST API. Centralises the base URL,
 *  auth header, API version, bounded GET retry and no-store caching. */
export async function githubFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const { pat } = getConfig();
  return githubFetchFor<T>({ pat }, path, options);
}

/** Raw-bytes variant of githubFetch for media (images). Uses the
 *  `application/vnd.github.raw` media type so the Contents endpoint streams
 *  the file bytes directly (works for files of any size, unlike the base64
 *  JSON representation). Same auth headers and error mapping as githubFetch. */
export async function githubFetchRaw(
  path: string,
  options: RequestInit = {}
): Promise<ArrayBuffer> {
  const { pat } = getConfig();
  return readRequestWithPat<ArrayBuffer>(
    pat,
    path,
    options,
    "application/vnd.github.raw",
    (res) => res.arrayBuffer(),
  );
}

// ── Base64 codec (GitHub Contents API exchanges base64-encoded UTF-8) ────

/** Decode a base64 string back to UTF-8 (for GitHub Contents API GET responses). */
export function decodeBase64(b64: string): string {
  return Buffer.from(b64, "base64").toString("utf-8");
}

// ── Raw API response shapes ─────────────────────────────────────────────

export interface GitHubContentItem {
  name: string;
  path: string;
  sha: string;
  size: number;
  url: string;
  html_url: string;
  git_url: string;
  download_url: string | null;
  type: "file" | "dir";
}

export interface FileListItem {
  name: string;
  path: string;
  sha: string;
  size: number;
}
