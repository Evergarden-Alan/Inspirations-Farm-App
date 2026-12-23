import { DailyDashboard } from "@/features/daily/daily-dashboard";
import { requirePageAuth } from "@/lib/auth";
import { loadTodayWorkspace } from "@/lib/dashboard-loader";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function TodayPage() {
  await requirePageAuth("/");
  const { daily } = await loadTodayWorkspace();

  return <DailyDashboard initialDaily={daily} />;
}
