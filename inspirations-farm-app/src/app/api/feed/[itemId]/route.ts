import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleFeedRead } from "@/lib/feed-handler";

export async function GET(request: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await context.params;
  return handleFeedRead(request, { kind: "detail", itemId }, { guard: (req) => guardApi(req) });
}
