import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleSchedulePreview } from "@/lib/schedule-handler";

export async function POST(request: NextRequest) {
  return handleSchedulePreview(request, { guard: (req) => guardApi(req, { mutation: true }) });
}
