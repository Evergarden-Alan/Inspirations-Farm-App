import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleResearch } from "@/lib/research-handler";

export async function GET(request: NextRequest) {
  return handleResearch(request, { kind: "preferences" }, { guard: (req) => guardApi(req) });
}
