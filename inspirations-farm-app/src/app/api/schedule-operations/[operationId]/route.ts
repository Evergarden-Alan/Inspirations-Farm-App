import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleScheduleOperation } from "@/lib/schedule-handler";

export async function GET(request: NextRequest, context: { params: Promise<{ operationId: string }> }) {
  const { operationId } = await context.params;
  return handleScheduleOperation(request, { guard: (req) => guardApi(req) }, operationId);
}
