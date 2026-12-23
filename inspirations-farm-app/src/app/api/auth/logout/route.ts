import { NextRequest, NextResponse } from "next/server";

import { clearSessionCookie, requireSameOrigin } from "@/lib/auth";

export async function POST(request: NextRequest) {
  if (!requireSameOrigin(request)) {
    return NextResponse.json(
      { ok: false, error: "Forbidden" },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: "/login", "Cache-Control": "private, no-store" },
  });
  clearSessionCookie(response);
  return response;
}
