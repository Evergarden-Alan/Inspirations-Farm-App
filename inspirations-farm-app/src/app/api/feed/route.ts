import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleFeedRead } from "@/lib/feed-handler";

export async function GET(request: NextRequest) {
  return handleFeedRead(request, { kind: "list" }, { guard: (req) => guardApi(req) });
}
