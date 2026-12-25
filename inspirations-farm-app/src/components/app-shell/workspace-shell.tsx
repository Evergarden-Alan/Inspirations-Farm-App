import { Sprout } from "lucide-react";

import { DeskCaptureButton } from "@/components/app-shell/capture-fab";
import { ThemeToggle } from "@/components/app-shell/theme-toggle";
import { ToastContainer } from "@/components/app-shell/toast";
import { getRequestLogicalDate } from "@/lib/request-date";
import { AppNav } from "./app-nav";
import { LogicalDayNotice, LogicalDayProvider } from "./logical-day-provider";
import { PendingRouteNotice } from "./pending-route-notice";
import { FeedPendingNotice } from "./feed-pending-notice";
import { ResearchPendingNotice } from "./research-pending-notice";
import { PendingProvider } from "./pending-provider";
import { CaptureProvider } from "@/features/capture/use-text-capture";
import { FeedPendingProvider } from "@/features/discover/feed-pending-provider";
import { ResearchPendingProvider } from "@/features/research/research-provider";
import { ResearchDraftProvider } from "@/features/research/draft-provider";
import { SchedulePendingProvider } from "@/features/daily/schedule-pending-provider";
import { SchedulePendingNotice } from "./schedule-pending-notice";
import { LogoutClear } from "./logout-clear";
import { CaptureSheet } from "@/features/capture/capture-sheet";
import { WorkspaceDateChip } from "./workspace-date-chip";
import { workspaceCapabilities } from "@/lib/research-availability";

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const today = getRequestLogicalDate();
  const capabilities = workspaceCapabilities();
  const discoverEnabled =
    (capabilities.feedEnabled || capabilities.researchReadable) && Boolean(process.env.FARM_CORE_BASE_URL);

  return (
    <LogicalDayProvider initialDate={today}>
    <PendingProvider>
    <FeedPendingProvider>
    <ResearchPendingProvider>
    <ResearchDraftProvider>
    <SchedulePendingProvider>
    <CaptureProvider>
    <LogoutClear />
    <div className="farm-app min-h-screen font-sans antialiased">
      <header className="farm-header sticky top-0 z-20">
        <div className="mx-auto flex min-h-[68px] max-w-[1280px] items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <div className="farm-brand-mark" aria-hidden="true">
              <Sprout className="size-5" strokeWidth={1.8} />
            </div>
            <div className="min-w-0">
              <p className="farm-kicker hidden sm:block">PERSONAL IDEA GARDEN</p>
              <h1 className="farm-display truncate text-xl font-semibold leading-none text-[var(--farm-ink)] sm:text-2xl">
                灵感农场
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <WorkspaceDateChip />
            <DeskCaptureButton />
            <ThemeToggle />
            <form action="/api/auth/logout" method="post">
              <button
                type="submit"
                className="min-h-11 min-w-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs font-medium text-[var(--farm-muted)] hover:bg-[var(--farm-paper-deep)] hover:text-[var(--farm-ink)]"
              >
                退出
              </button>
            </form>
          </div>
        </div>
      </header>

      <AppNav variant="desktop" discoverEnabled={discoverEnabled} />

      <main className="mx-auto w-full max-w-3xl px-4 pb-[calc(9rem+env(safe-area-inset-bottom))] pt-5 sm:px-6 lg:max-w-[960px] lg:pb-20 lg:pt-7 lg:px-8">
        <LogicalDayNotice />
        <FeedPendingNotice />
        <ResearchPendingNotice />
        <SchedulePendingNotice />
        <PendingRouteNotice />
        {children}
      </main>

      <CaptureSheet />
      <ToastContainer />
      <AppNav variant="mobile" discoverEnabled={discoverEnabled} />
    </div>
    </CaptureProvider>
    </SchedulePendingProvider>
    </ResearchDraftProvider>
    </ResearchPendingProvider>
    </FeedPendingProvider>
    </PendingProvider>
    </LogicalDayProvider>
  );
}
