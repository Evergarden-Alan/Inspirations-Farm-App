import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_OPTIONS,
  createSessionToken,
  isSameOrigin,
  pinMatches,
  readAuthConfig,
  sanitizeReturnTo,
  verifySessionToken,
  type SessionPayload,
} from "./auth-core";

function verifyToken(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  try {
    return verifySessionToken(token, Math.floor(Date.now() / 1000), readAuthConfig());
  } catch {
    return null;
  }
}

export function isValidSessionToken(token: string | undefined): boolean {
  return verifyToken(token) !== null;
}

export async function requirePageAuth(returnTo: string): Promise<void> {
  const cookieStore = await cookies();
  if (verifyToken(cookieStore.get(SESSION_COOKIE_NAME)?.value)) return;
  redirect(`/login?returnTo=${encodeURIComponent(sanitizeReturnTo(returnTo))}`);
}

export function requireApiAuth(request: NextRequest): boolean {
  return verifyToken(request.cookies.get(SESSION_COOKIE_NAME)?.value) !== null;
}

/** Temporary compatibility shim for legacy routes; removed in Task 6. */
export function validatePin(request: NextRequest): boolean {
  return requireApiAuth(request);
}

function expectedOrigin(request: NextRequest): string {
  const configured = process.env.APP_ORIGIN?.replace(/\/+$/, "");
  if (configured) return configured;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!host) return "";
  const protocol = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
  return `${protocol}://${host}`;
}

export function requireSameOrigin(request: NextRequest): boolean {
  const expected = expectedOrigin(request);
  return expected.length > 0 && isSameOrigin(request.headers.get("origin"), expected);
}

export function guardApi(
  request: NextRequest,
  options: { mutation?: boolean } = {},
): Response | null {
  if (!requireApiAuth(request)) {
    return Response.json(
      { ok: false, error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (options.mutation && !requireSameOrigin(request)) {
    return Response.json(
      { ok: false, error: "Forbidden" },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return null;
}

export function checkPin(pin: unknown): boolean {
  return pinMatches(pin, process.env.APP_PIN);
}

export function createSessionCookieValue(): string {
  return createSessionToken(Math.floor(Date.now() / 1000), readAuthConfig());
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, SESSION_COOKIE_OPTIONS);
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
}

export function getClientIp(request: NextRequest): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}
