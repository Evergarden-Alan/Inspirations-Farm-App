import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import {
  listInspirationsWithContent,
  createInspiration,
  deleteFile,
  updateFileStatus,
  archiveInspiration,
  appendInspirationPatch,
  syncIdeasState,
} from "@/lib/github";
import { guardApi } from "@/lib/auth";
import { getBeijingTimestamp } from "@/lib/beijing-time";
import { GitHubApiError } from "@/lib/github-client";


/** Map a thrown error to this route's HTTP response by error type, not by
 *  string-matching the message. GitHub 4xx statuses pass through (e.g. 404
 *  so clients can distinguish not-found from server errors), except 409 —
 *  callers of this legacy route don't replay conflicts, so a conflict is
 *  surfaced as a plain 500. */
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
 */
export async function GET(request: NextRequest) {
  const denied = guardApi(request);
  if (denied) return denied;
  try {
    const items = await listInspirationsWithContent();
    return Response.json({ ok: true, items });
  } catch (err: unknown) {
    return githubErrorResponse(err);
  }
}

/**
 * POST /api/github
 * Creates a new timestamp-named .md file under Inspirations/.
 * Body: { content: string, priority?: string, tags?: string[] }
 */
export async function POST(request: NextRequest) {
  const denied = guardApi(request, { mutation: true });
  if (denied) return denied;
  try {
    const body = await request.json();

    // ── Sync ideas state (Obsidian reconciliation) ──────
    if (body.action === "syncIdeas") {
      const ideaIds = body.ideaIds;
      if (!Array.isArray(ideaIds) || ideaIds.length === 0) {
        return Response.json(
          { ok: false, error: "Missing or invalid 'ideaIds' array" },
          { status: 400 }
        );
      }
      const result = await syncIdeasState(ideaIds);
      revalidatePath("/");
      return Response.json({ ok: true, ...result });
    }

    const { content, priority, tags } = body;

    if (!content || typeof content !== "string") {
      return Response.json(
        { ok: false, error: "Missing or invalid 'content' field" },
        { status: 400 }
      );
    }

    // Input validation: enforce reasonable limits to prevent abuse
    if (content.length > 10000) {
      return Response.json(
        { ok: false, error: "Content too long (max 10,000 characters)" },
        { status: 400 }
      );
    }

    if (Array.isArray(tags)) {
      if (tags.length > 10) {
        return Response.json(
          { ok: false, error: "Too many tags (max 10)" },
          { status: 400 }
        );
      }
      if (tags.some((t) => typeof t !== "string" || t.length > 50)) {
        return Response.json(
          { ok: false, error: "Invalid tag (max 50 characters each)" },
          { status: 400 }
        );
      }
    }

    const filename = `${getBeijingTimestamp()}.md`;
    const result = await createInspiration(
      filename,
      content,
      priority || "p2",
      Array.isArray(tags) ? tags : []
    );

    revalidatePath("/");
    return Response.json({ ok: true, ...result });
  } catch (err: unknown) {
    return githubErrorResponse(err);
  }
}

/**
 * DELETE /api/github
 * Deletes a file from the Inspirations/ directory.
 * Body: { path: string, sha: string }
 */
export async function DELETE(request: NextRequest) {
  const denied = guardApi(request, { mutation: true });
  if (denied) return denied;
  try {
    const { path, sha } = await request.json();

    if (!path || !sha) {
      return Response.json(
        { ok: false, error: "Missing 'path' or 'sha' field" },
        { status: 400 }
      );
    }

    await deleteFile(path, sha);
    revalidatePath("/");
    return Response.json({ ok: true });
  } catch (err: unknown) {
    return githubErrorResponse(err);
  }
}

/**
 * PUT /api/github
 * Updates the status field of a file's YAML frontmatter.
 *
 * Body (direct):  { path: string, sha: string, status: string }
 * Body (archive): { ideaId: string, status: "completed" }
 */
export async function PUT(request: NextRequest) {
  const denied = guardApi(request, { mutation: true });
  if (denied) return denied;
  try {
    const body = await request.json();

    // Archive by ideaId
    if (body.ideaId) {
      const filePath = `Inspirations/${body.ideaId}.md`;
      await archiveInspiration(filePath);
      revalidatePath("/");
      return Response.json({ ok: true, path: filePath });
    }

    // Direct update by path + sha
    const { path, sha, status } = body;
    if (!path || !sha || !status) {
      return Response.json(
        { ok: false, error: "Missing 'path', 'sha', or 'status' field" },
        { status: 400 }
      );
    }

    const result = await updateFileStatus(path, sha, status);
    revalidatePath("/");
    return Response.json({ ok: true, ...result });
  } catch (err: unknown) {
    return githubErrorResponse(err);
  }
}

/**
 * PATCH /api/github
 * Appends a timestamped patch to an inspiration file's ## 追加记录 section.
 * Body: { path: string, content: string }
 */
export async function PATCH(request: NextRequest) {
  const denied = guardApi(request, { mutation: true });
  if (denied) return denied;
  try {
    const body = await request.json();
    const { path, content } = body;

    if (!path || typeof path !== "string") {
      return Response.json(
        { ok: false, error: "Missing or invalid 'path' field" },
        { status: 400 }
      );
    }
    if (!content || typeof content !== "string" || !content.trim()) {
      return Response.json(
        { ok: false, error: "Missing or invalid 'content' field" },
        { status: 400 }
      );
    }

    const result = await appendInspirationPatch(path, content.trim());

    revalidatePath("/");
    return Response.json({ ok: true, sha: result.sha, patch: result.patch });
  } catch (err: unknown) {
    return githubErrorResponse(err);
  }
}
