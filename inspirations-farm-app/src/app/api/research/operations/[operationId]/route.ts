import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleResearch } from "@/lib/research-handler";

export async function GET(request: NextRequest, context: { params: Promise<{ operationId: string }> }) {
  const { operationId } = await context.params;
  return handleResearch(request, { kind: "receipt", operationId }, { guard: (req) => guardApi(req) });
}
