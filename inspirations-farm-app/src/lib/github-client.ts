/**
 * Low-level GitHub REST API client.
 *
 * Pure network concerns only: auth/config, the fetch wrapper, conflict-retry,
 * base64 codec, and the raw API response shapes. No business logic and no
 * markdown parsing — those live in github.ts (data service) and
 * markdown-utils.ts respectively.
 */

const GITHUB_API = (process.env.GITHUB_API_BASE_URL ?? "https://api.github.com").replace(/\/+$/, "");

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

  return { pat, owner, repo };
}

export class GitHubApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

/** Error thrown when a GitHub write conflicts (HTTP 409) — the file's blob SHA
 *  changed between our GET and PUT. Callers can catch this and retry. */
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

/** Retry a write operation on HTTP 409 (stale SHA). The operation `fn` must
 *  GET the current SHA + content internally before its PUT; on a 409 the file
 *  changed between that GET and the PUT, so we retry and `fn` re-GETs the
 *  fresh SHA + content. Max 2 attempts.
 *
 *  The GET inside `fn` is necessary, not redundant: the write methods here edit
 *  YAML frontmatter, so they need the file's raw content, which callers don't
 *  supply. There is therefore no caller-held SHA to short-circuit the GET with,
 *  and this helper takes no `initialSha`. */
export async function withConflictRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastErr = err;
      if (err instanceof GitHubConflictError) {
        // Stale SHA — retry; fn will re-GET the fresh SHA + content.
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/** Parameterised variant of githubFetch for callers targeting a repo other
 *  than the default vault (REPO_OWNER/REPO_NAME). Same auth headers, base
 *  URL, and error mapping as githubFetch. */
export async function githubFetchFor<T = unknown>(
  creds: { pat: string },
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const url = `${GITHUB_API}${path}`;

  const res = await fetch(url, {
    ...options,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${creds.pat}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...options.headers,
    },
  });

  if (!res.ok) {
    const body = await res.text();
    const safeMessage = `GitHub API error ${res.status}`;

    // Log full error server-side for debugging, but only expose sanitized
    // message to client to prevent leaking tokens, file paths, or internal details
    console.error(`[githubFetchFor] ${path}:`, body.slice(0, 500));

    // 409 = stale SHA (someone wrote between our GET and PUT). Surface as a
    // typed error so callers can re-fetch the SHA and retry the write.
    if (res.status === 409) {
      throw new GitHubConflictError(safeMessage);
    }
    // 403 + remaining:0 = hourly quota exhausted (GitHub rate-limits with 403,
    // not 429) — say so, or it masquerades as a permissions problem.
    if (
      res.status === 403 &&
      res.headers.get("x-ratelimit-remaining") === "0"
    ) {
      const resetSec = Number(res.headers.get("x-ratelimit-reset"));
      if (Number.isFinite(resetSec) && resetSec > 0) {
        throw new GitHubRateLimitError(new Date(resetSec * 1000));
      }
    }
    throw new GitHubApiError(safeMessage, res.status);
  }

  return res.json() as Promise<T>;
}

/** Authorised fetch wrapper for the GitHub REST API. Centralises the base URL,
 *  auth header, API version, and no-store caching. Throws GitHubConflictError
 *  on 409 (so callers can retry) and a plain Error on other non-2xx statuses. */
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
  const url = `${GITHUB_API}${path}`;

  const res = await fetch(url, {
    ...options,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${pat}`,
      Accept: "application/vnd.github.raw",
      "X-GitHub-Api-Version": "2022-11-28",
      ...options.headers,
    },
  });

  if (!res.ok) {
    const body = await res.text();
    const safeMessage = `GitHub API error ${res.status}`;
    console.error(`[githubFetchRaw] ${path}:`, body.slice(0, 500));
    if (res.status === 409) {
      throw new GitHubConflictError(safeMessage);
    }
    throw new GitHubApiError(safeMessage, res.status);
  }

  return res.arrayBuffer();
}

// ── Base64 codec (GitHub Contents API exchanges base64-encoded UTF-8) ────

/** Encode a UTF-8 string to base64 (for GitHub Contents API PUT bodies). */
export function encodeBase64(text: string): string {
  return Buffer.from(text, "utf-8").toString("base64");
}

/** Decode a base64 string back to UTF-8 (for GitHub Contents API GET responses). */
export function decodeBase64(b64: string): string {
  return Buffer.from(b64, "base64").toString("utf-8");
}

/** Encode raw bytes to base64 (binary uploads — e.g. image attachments). */
export function encodeBase64Bytes(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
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
