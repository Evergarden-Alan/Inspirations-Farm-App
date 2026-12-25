import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleFeedWrite } from "@/lib/feed-handler";

export async function POST(request: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await context.params;
  return handleFeedWrite(request, { kind: "positions", itemId }, { guard: (req) => guardApi(req, { mutation: true }) });
}
