/**
 * Client-side fetch wrapper.
 * Uses the HttpOnly session cookie; on 401 clears page memory and performs
 * a full navigation to the public login page.
 */

import { clearAttachmentObjectUrls } from "./attachment-cache";
import { captureError } from "./sentry";

export class AuthError extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "AuthError";
  }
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
  const { retryOnNetworkError = true, ...requestOptions } = options;
  const maxRetries = retryOnNetworkError ? 2 : 0;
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
