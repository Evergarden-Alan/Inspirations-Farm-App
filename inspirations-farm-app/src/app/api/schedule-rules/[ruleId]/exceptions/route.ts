import type { NextRequest } from "next/server";
import { guardApi } from "@/lib/auth";
import { handleScheduleWrite } from "@/lib/schedule-handler";

export async function POST(request: NextRequest, context: { params: Promise<{ ruleId: string }> }) {
  const { ruleId } = await context.params;
  return handleScheduleWrite(request, { guard: (req) => guardApi(req, { mutation: true }) }, ruleId);
}
