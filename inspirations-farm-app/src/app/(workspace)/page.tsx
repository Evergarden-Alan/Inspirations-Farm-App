import { DailyDashboard } from "@/features/daily/daily-dashboard";
import { requirePageAuth } from "@/lib/auth";
import { getRequestLogicalDate } from "@/lib/request-date";
import { loadTodayWorkspace } from "@/lib/dashboard-loader";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function TodayPage() {
  await requirePageAuth("/");
  const date = getRequestLogicalDate();
  const { daily } = await loadTodayWorkspace(date);

  return <DailyDashboard initialSnapshot={daily} initialDate={date} />;
}
