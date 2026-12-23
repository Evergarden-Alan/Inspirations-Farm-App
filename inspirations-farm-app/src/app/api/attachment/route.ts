import { NextRequest } from "next/server";

import { MIME_BY_EXT, getAttachmentsDir, isSafeAttachmentFilename } from "@/lib/attachments";
import { guardApi } from "@/lib/auth";
import { GitHubApiError, getRawFile } from "@/lib/github";

/**
 * GET /api/attachment?file=<bare filename> — proxy image bytes from the
 * private repo. The browser sends the HttpOnly session cookie via apiFetch
 * and renders the bytes as an object URL. Serves only files inside ATTACHMENTS_DIR.
 * All writes go through POST /api/operations.
 */
export async function GET(request: NextRequest) {
  const denied = guardApi(request);
  if (denied) return denied;

  const file = request.nextUrl.searchParams.get("file");
  if (!file || !isSafeAttachmentFilename(file)) {
    return Response.json({ ok: false, error: "Invalid file" }, { status: 400 });
  }

  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  try {
    const buffer = await getRawFile(`${getAttachmentsDir()}/${file}`);
    return new Response(buffer, {
      headers: {
        "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err: unknown) {
    if (err instanceof GitHubApiError && err.status === 404) {
      return Response.json({ ok: false, error: "Not found" }, { status: 404 });
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
