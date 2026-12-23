import { NextRequest, NextResponse } from "next/server";

import { guardApi } from "@/lib/auth";
import { readLimitedBody, RequestBodyTooLargeError } from "@/lib/attachments";
import { executeOperation, type OperationKind, type OperationRequest } from "@/lib/operation-engine";
import { OPERATION_BODY_MAX_BYTES, OperationError, isValidOperationId } from "@/lib/write-contract";

function json(status: number, body: unknown) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: NextRequest) {
  const denied = guardApi(request, { mutation: true });
  if (denied) return denied;

  let bytes: Uint8Array;
  try {
    bytes = await readLimitedBody(request, OPERATION_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json(error.status, { ok: false, code: "BODY_TOO_LARGE", error: "Request body is too large" });
    }
    return json(400, { ok: false, code: "INVALID_BODY", error: "Invalid request body" });
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json(400, { ok: false, code: "INVALID_JSON", error: "Invalid JSON" });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { ok: false, code: "INVALID_BODY", error: "Invalid request body" });
  }
  const candidate = body as Record<string, unknown>;
  if (!isValidOperationId(candidate.operationId)) {
    return json(400, { ok: false, code: "INVALID_OPERATION_ID", error: "Invalid operationId" });
  }
  if (typeof candidate.kind !== "string") {
    return json(400, { ok: false, code: "UNKNOWN_KIND", error: "Unknown operation kind" });
  }
  const operationRequest: OperationRequest = {
    operationId: candidate.operationId,
    kind: candidate.kind as OperationKind,
    targetDate: typeof candidate.targetDate === "string" ? candidate.targetDate : null,
    targetId: typeof candidate.targetId === "string" ? candidate.targetId : null,
    baseRevision: typeof candidate.baseRevision === "string" ? candidate.baseRevision : null,
    payload: candidate.payload ?? null,
  };
  try {
    const result = await executeOperation(operationRequest);
    if (!result.ok && result.state === "pending_verification") {
      return json(409, { ...result, state: "pending_verification" });
    }
    return json(result.ok ? 200 : 409, result);
  } catch (error) {
    if (error instanceof OperationError) {
      return json(error.status, { ok: false, code: error.code, error: error.message, details: error.details });
    }
    console.error("[operations] unexpected error", { operationId: operationRequest.operationId, kind: operationRequest.kind });
    return json(500, { ok: false, code: "INTERNAL_ERROR", error: "Internal error" });
  }
}
