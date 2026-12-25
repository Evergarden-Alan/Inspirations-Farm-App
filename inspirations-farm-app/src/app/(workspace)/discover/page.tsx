import { requirePageAuth } from "@/lib/auth";
import { DiscoverView } from "@/features/discover/discover-view";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function DiscoverPage() {
  await requirePageAuth("/discover");
  const feedEnabled =
    process.env.FARM_FEED_ENABLED === "1" &&
    Boolean(process.env.FARM_CORE_BASE_URL) &&
    Boolean(process.env.FARM_FEED_READ_TOKEN);
  const writeEnabled =
    feedEnabled &&
    process.env.FARM_FEED_WRITE_ENABLED === "1" &&
    Boolean(process.env.FARM_FEED_WRITE_TOKEN);
  return <DiscoverView feedEnabled={feedEnabled} writeEnabled={writeEnabled} />;
}
