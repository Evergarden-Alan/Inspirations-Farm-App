import { NextRequest, NextResponse } from "next/server";

import {
  SESSION_COOKIE_NAME,
  readAuthConfig,
  sanitizeReturnTo,
  verifySessionToken,
} from "@/lib/auth-core";

function hasValidSession(request: NextRequest): boolean {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return false;
  try {
    return verifySessionToken(token, Math.floor(Date.now() / 1000), readAuthConfig()) !== null;
  } catch {
    return false;
  }
}

export function proxy(request: NextRequest) {
  if (hasValidSession(request)) return NextResponse.next();
  const returnTo = sanitizeReturnTo(`${request.nextUrl.pathname}${request.nextUrl.search}`);
  const loginUrl = new URL(`/login?returnTo=${encodeURIComponent(returnTo)}`, request.url);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/", "/inspirations/:path*", "/jottings/:path*"],
};
