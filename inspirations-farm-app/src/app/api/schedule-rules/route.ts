import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleScheduleRead, handleScheduleWrite } from "@/lib/schedule-handler";

export async function GET(request: NextRequest) {
  return handleScheduleRead(request, { guard: (req) => guardApi(req) });
}

export async function POST(request: NextRequest) {
  return handleScheduleWrite(request, { guard: (req) => guardApi(req, { mutation: true }) });
}
