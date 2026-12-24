/**
 * Client-side fetch wrapper.
 * Uses the HttpOnly session cookie; on 401 clears page memory and performs
 * a full navigation to the public login page. Only GET requests are retried
 * automatically; mutations go through apiOperation with a stable operationId
 * and are never replayed blindly.
 */

import { clearAttachmentObjectUrls } from "./attachment-cache";
import type { OperationKind } from "./operation-engine";
import { createOperationId } from "./operation-id";
import { captureError } from "./sentry";

export class AuthError extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "AuthError";
  }
}

export interface OperationResponse {
  ok: boolean;
  state: "committed" | "noop" | "duplicate" | "pending_verification" | "error";
  operationId?: string;
  revision?: string;
  commitOid?: string;
  commitUrl?: string;
  result?: Record<string, unknown>;
  code?: string;
  error?: string;
}

export interface OperationCallOptions {
  operationId?: string;
  targetDate?: string | null;
  targetId?: string | null;
  baseRevision?: string | null;
}

let redirectingToLogin = false;

function redirectToLogin(): void {
  if (typeof window === "undefined" || redirectingToLogin) return;
  if (window.location.pathname.startsWith("/login")) return;
  redirectingToLogin = true;
  const returnTo = `${window.location.pathname}${window.location.search}`;
  // Full navigation is required to clear DOM, component state and blob URLs.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/login?returnTo=${encodeURIComponent(returnTo)}`);
}

interface ApiFetchOptions extends RequestInit {
  retryOnNetworkError?: boolean;
}

export async function apiFetch(url: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { retryOnNetworkError, ...requestOptions } = options;
  const method = (requestOptions.method ?? "GET").toUpperCase();
  const shouldRetry = retryOnNetworkError ?? method === "GET";
  const maxRetries = shouldRetry ? 2 : 0;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        ...requestOptions,
        credentials: "same-origin",
        headers: {
          ...(requestOptions.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
          ...requestOptions.headers,
        },
      });
      if (res.status === 401) {
        clearAttachmentObjectUrls();
        redirectToLogin();
        throw new AuthError();
      }
      return res;
    } catch (err) {
      if (err instanceof AuthError) throw err;
      lastError = err instanceof Error ? err : new Error("Network error");
      captureError(lastError, { url, attempt, maxRetries });
      if (attempt === maxRetries) break;
      await new Promise((resolve) => setTimeout(resolve, 200 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

export async function apiOperation(
  kind: OperationKind,
  payload: unknown = {},
  options: OperationCallOptions = {},
): Promise<OperationResponse> {
  const operationId = options.operationId ?? createOperationId();
  try {
    const res = await apiFetch("/api/operations", {
      method: "POST",
      retryOnNetworkError: false,
      body: JSON.stringify({
        operationId,
        kind,
        targetDate: options.targetDate ?? null,
        targetId: options.targetId ?? null,
        baseRevision: options.baseRevision ?? null,
        payload,
      }),
    });
    const data = (await res.json().catch(() => null)) as Partial<OperationResponse> | null;
    if (!data) return { ok: false, state: "pending_verification", operationId, error: "结果待确认" };
    return {
      ok: data.ok === true,
      state: data.state ?? (data.ok ? "committed" : "error"),
      operationId: data.operationId ?? operationId,
      revision: data.revision,
      commitOid: data.commitOid,
      commitUrl: data.commitUrl,
      result: data.result,
      code: data.code,
      error: data.error,
    };
  } catch (error) {
    if (error instanceof AuthError) throw error;
    return { ok: false, state: "pending_verification", operationId, error: "结果待确认" };
  }
}

export async function getOperationStatus(operationId: string): Promise<OperationResponse> {
  const res = await apiFetch(`/api/operations/${encodeURIComponent(operationId)}`);
  const data = (await res.json().catch(() => null)) as Partial<OperationResponse> | null;
  if (!data) return { ok: false, state: "error", operationId, error: "核对失败" };
  return {
    ok: data.ok === true,
    state: data.state ?? "error",
    operationId,
    revision: data.revision,
    commitOid: data.commitOid,
    commitUrl: data.commitUrl,
    error: data.error,
  };
}
