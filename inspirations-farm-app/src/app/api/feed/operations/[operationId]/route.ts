import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleFeedRead } from "@/lib/feed-handler";

export async function GET(request: NextRequest, context: { params: Promise<{ operationId: string }> }) {
  const { operationId } = await context.params;
  return handleFeedRead(request, { kind: "receipt", operationId }, { guard: (req) => guardApi(req) });
}
