"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useFeedPending, useFeedPendingRegistry } from "@/features/discover/feed-pending-provider";
import { checkFeedReceipt } from "@/features/discover/use-feed";
import { toast } from "@/components/app-shell/toast";
import { feedPendingNoticeVisible } from "@/features/discover/pending-visibility";

/**
 * Keeps one pending feed write visible across routes. Verification only
 * re-reads the original operation id; it never re-sends the command.
 */
export function FeedPendingNotice() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const pending = useFeedPending();
  const registry = useFeedPendingRegistry();
  if (!pending || pending.phase !== "pending") return null;
  const section = searchParams.get("section");
  if (!feedPendingNoticeVisible(pathname, section)) return null;

  async function verify() {
    if (!pending) return;
    const result = await checkFeedReceipt(pending.itemId, pending.operationId);
    if (!result.ok) {
      toast.info("结果仍未确认，请稍后再核对");
      return;
    }
    registry.clear(pending.operationId);
    toast.success("变更已确认");
  }

  return (
    <div className="mb-4 space-y-2">
      <div
        data-operation-id={pending.operationId}
        role="alert"
        className="farm-alert-error flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs"
      >
        <span>探索中的变更结果待确认</span>
        <span className="flex shrink-0 items-center gap-3">
          <button type="button" onClick={() => void verify()} className="underline">
            核对结果
          </button>
          <Link href={`/discover?item=${encodeURIComponent(pending.itemId)}`} className="underline">
            返回原公告核对
          </Link>
        </span>
      </div>
    </div>
  );
}
