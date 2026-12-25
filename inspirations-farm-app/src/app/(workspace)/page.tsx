import { DailyDashboard } from "@/features/daily/daily-dashboard";
import { requirePageAuth } from "@/lib/auth";
import { getRequestLogicalDate } from "@/lib/request-date";
import { loadTodayWorkspace } from "@/lib/dashboard-loader";
import { todayExtrasEnabledFromEnv } from "@/lib/today-extras-handler";
import type { ScheduleAccess } from "@/features/daily/schedule-editor";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function TodayPage() {
  await requirePageAuth("/");
  const date = getRequestLogicalDate();
  const { daily } = await loadTodayWorkspace(date);

  const extrasEnabled = todayExtrasEnabledFromEnv();
  const scheduleAccess: ScheduleAccess = {
    read: process.env.FARM_SCHEDULE_ENABLED === "1" && Boolean(process.env.FARM_CORE_BASE_URL),
    write: process.env.FARM_SCHEDULE_ENABLED === "1"
      && process.env.FARM_SCHEDULE_WRITE_ENABLED !== "0"
      && Boolean(process.env.FARM_CORE_WRITE_TOKEN)
      && Boolean(process.env.FARM_CORE_BASE_URL),
  };

  return <DailyDashboard initialSnapshot={daily} initialDate={date} extrasEnabled={extrasEnabled} scheduleAccess={scheduleAccess} />;
}
