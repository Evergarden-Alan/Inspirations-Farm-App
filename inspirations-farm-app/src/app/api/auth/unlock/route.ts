import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import {
  checkPin,
  createSessionCookieValue,
  getClientIp,
  requireSameOrigin,
  setSessionCookie,
} from "@/lib/auth";
import { isValidPinFormat, sanitizeReturnTo } from "@/lib/auth-core";
import { readLimitedBody, RequestBodyTooLargeError } from "@/lib/attachments";
import {
  RateLimitUnavailableError,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from "@/lib/login-rate-limit";

const MAX_UNLOCK_BODY_BYTES = 512;

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", ...headers },
  });
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();
  if (!requireSameOrigin(request)) return json(403, { ok: false, error: "Forbidden" });

  let body: unknown;
  try {
    const bytes = await readLimitedBody(request, MAX_UNLOCK_BODY_BYTES);
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json(error.status, { ok: false, error: "Invalid request" });
    }
    return json(400, { ok: false, error: "Invalid request" });
  }
  if (!body || typeof body !== "object") return json(400, { ok: false, error: "Invalid request" });

  const { pin, returnTo } = body as { pin?: unknown; returnTo?: unknown };
  if (!isValidPinFormat(pin)) return json(400, { ok: false, error: "Invalid PIN format" });

  const ip = getClientIp(request);
  let reservation;
  try {
    reservation = await reserveLoginAttempt(ip);
  } catch (error) {
    const category = error instanceof RateLimitUnavailableError ? "rate_limit_unavailable" : "rate_limit_error";
    console.error("[auth] unlock unavailable", { requestId, category });
    return json(503, { ok: false, error: "Login temporarily unavailable" }, { "Retry-After": "15" });
  }
  if (!reservation.allowed) {
    console.warn("[auth] unlock denied", {
      requestId,
      category: "rate_limited",
      retryAfterSeconds: reservation.retryAfterSeconds,
    });
    return json(
      429,
      { ok: false, error: "Too many attempts" },
      { "Retry-After": String(reservation.retryAfterSeconds) },
    );
  }

  if (!checkPin(pin)) {
    console.warn("[auth] unlock rejected", { requestId, category: "invalid_pin" });
    return json(401, { ok: false, error: "Invalid PIN" });
  }

  try {
    await releaseLoginAttempt(ip);
  } catch {
    console.error("[auth] unlock counter release failed", { requestId, category: "counter_release_failed" });
  }

  let token: string;
  try {
    token = createSessionCookieValue();
  } catch {
    console.error("[auth] unlock config unavailable", { requestId, category: "config_error" });
    return json(503, { ok: false, error: "Login temporarily unavailable" });
  }

  const response = json(200, { ok: true, returnTo: sanitizeReturnTo(returnTo) });
  setSessionCookie(response, token);
  console.info("[auth] unlock ok", { requestId, category: "success" });
  return response;
}
