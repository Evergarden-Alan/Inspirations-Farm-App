"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { DiscoverView } from "@/features/discover/discover-view";
import { ResearchView } from "@/features/research/research-view";
import { sectionHref, cleanSectionParams } from "@/lib/research-availability";

export function DiscoverSections({
  section,
  feedEnabled,
  feedWriteEnabled,
  researchEnabled,
  researchWriteEnabled,
}: {
  section: "jobs" | "research" | null;
  feedEnabled: boolean;
  feedWriteEnabled: boolean;
  researchEnabled: boolean;
  researchWriteEnabled: boolean;
}) {
  const searchParams = useSearchParams();
  const search = new URLSearchParams(searchParams.toString());
  if (section === null) {
    if (feedEnabled) {
      return <DiscoverView feedEnabled={feedEnabled} writeEnabled={feedWriteEnabled} />;
    }
    return (
      <div className="farm-panel rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-6 text-sm text-[var(--farm-muted)]">
        探索功能尚未启用。
      </div>
    );
  }
  const both = feedEnabled && researchEnabled;
  const jobsHref = sectionHref("jobs", cleanSectionParams("jobs", search));
  const researchHref = sectionHref("research", cleanSectionParams("research", search));
  return (
    <div className="farm-discover-sections">
      {both && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2" role="navigation" aria-label="探索分区">
          <div className="flex gap-1 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-1">
            <Link
              href={jobsHref}
              prefetch={false}
              aria-current={section === "jobs" ? "page" : undefined}
              className="flex min-h-11 items-center rounded-xl px-4 text-sm font-medium text-[var(--farm-ink)] aria-[current=page]:bg-[var(--farm-paper-deep)] aria-[current=page]:text-[var(--farm-ink)]"
            >
              岗位
            </Link>
            <Link
              href={researchHref}
              prefetch={false}
              aria-current={section === "research" ? "page" : undefined}
              className="flex min-h-11 items-center rounded-xl px-4 text-sm font-medium text-[var(--farm-muted)] aria-[current=page]:bg-[var(--farm-paper-deep)] aria-[current=page]:text-[var(--farm-ink)]"
            >
              科研
            </Link>
          </div>
          <span className="text-xs text-[var(--farm-muted)]">两个独立分区：切换不会合并数据或触发另一分区的请求。</span>
        </div>
      )}
      {section === "research" ? (
        <ResearchView researchEnabled={researchEnabled} writeEnabled={researchWriteEnabled} />
      ) : (
        <DiscoverView feedEnabled={feedEnabled} writeEnabled={feedWriteEnabled} />
      )}
    </div>
  );
}
