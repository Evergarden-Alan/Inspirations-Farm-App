import { InspirationFeed } from "@/features/inspirations/inspiration-feed";
import { requirePageAuth } from "@/lib/auth";
import { getInspirations } from "@/lib/data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function InspirationsPage() {
  await requirePageAuth("/inspirations");
  const items = await getInspirations();

  return <InspirationFeed initialItems={items} />;
}
