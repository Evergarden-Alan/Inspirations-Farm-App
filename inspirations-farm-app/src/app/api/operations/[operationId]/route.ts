import { NextRequest, NextResponse } from "next/server";

import { guardApi } from "@/lib/auth";
import { getOperationStatus } from "@/lib/operation-engine";
import { OperationError, isValidOperationId } from "@/lib/write-contract";

function json(status: number, body: unknown) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ operationId: string }> },
) {
  const denied = guardApi(request);
  if (denied) return denied;
  const { operationId } = await context.params;
  if (!isValidOperationId(operationId)) {
    return json(400, { ok: false, code: "INVALID_OPERATION_ID", error: "Invalid operationId" });
  }
  try {
    const status = await getOperationStatus(operationId);
    return json(200, { ok: true, ...status });
  } catch (error) {
    if (error instanceof OperationError) {
      return json(error.status, { ok: false, code: error.code, error: error.message });
    }
    return json(503, { ok: false, code: "GITHUB_UNAVAILABLE", error: "Status unavailable" });
  }
}
