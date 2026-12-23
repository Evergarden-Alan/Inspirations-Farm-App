import { NextRequest } from "next/server";

import { guardApi } from "@/lib/auth";
import { getDailyJournal } from "@/lib/github";

/**
 * GET /api/daily?date=YYYY-MM-DD
 * Returns the daily journal for the given date, or { exists: false }.
 * All writes go through POST /api/operations.
 */
export async function GET(request: NextRequest) {
  const denied = guardApi(request);
  if (denied) return denied;
  try {
    const date = request.nextUrl.searchParams.get("date");
    if (!date) {
      return Response.json(
        { ok: false, error: "Missing 'date' query parameter" },
        { status: 400 }
      );
    }

    const journal = await getDailyJournal(date);
    return Response.json({ ok: true, ...journal });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
