import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleResearch } from "@/lib/research-handler";

export async function POST(request: NextRequest) {
  return handleResearch(request, { kind: "commands" }, { guard: (req) => guardApi(req, { mutation: true }) });
}
