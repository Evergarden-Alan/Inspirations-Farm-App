import { NextRequest } from "next/server";

import { guardApi } from "@/lib/auth";
import { listInspirationsWithContent } from "@/lib/github";
import { GitHubApiError } from "@/lib/github-client";

function githubErrorResponse(err: unknown) {
  const message = err instanceof Error ? err.message : "Unknown error";
  const status =
    err instanceof GitHubApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 409
      ? err.status
      : 500;
  return Response.json({ ok: false, error: message }, { status });
}

/**
 * GET /api/github
 * Lists all active inspiration files with content and parsed metadata.
 * All writes go through POST /api/operations.
 */
export async function GET(request: NextRequest) {
  const denied = guardApi(request);
  if (denied) return denied;
  try {
    const archived = request.nextUrl.searchParams.get("archived") === "1";
    const items = archived
      ? (await listInspirationsWithContent({ includeCompleted: true })).filter((item) => item.status === "completed")
      : await listInspirationsWithContent();
    return Response.json({ ok: true, items });
  } catch (err: unknown) {
    return githubErrorResponse(err);
  }
}
