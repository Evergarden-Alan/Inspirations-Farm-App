import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleTodayExtras } from "@/lib/today-extras-handler";

export async function GET(request: NextRequest) {
  return handleTodayExtras(request, { guard: (req) => guardApi(req) });
}
