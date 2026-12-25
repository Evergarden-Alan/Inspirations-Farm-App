import { requirePageAuth } from "@/lib/auth";
import { workspaceCapabilities, researchAvailability, resolveDiscoverSection } from "@/lib/research-availability";
import { DiscoverSections } from "@/features/discover/discover-sections";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function DiscoverPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageAuth("/discover");
  const params = await searchParams;
  const rawSection = typeof params.section === "string" ? params.section : null;
  const caps = workspaceCapabilities();
  const availability = researchAvailability({
    feedEnabled: caps.feedEnabled,
    researchEnabled: caps.researchEnabled,
    researchRead: caps.researchReadable,
    researchWrite: caps.researchWritable,
  });
  const section = resolveDiscoverSection(availability, rawSection);
  return (
    <DiscoverSections
      section={section}
      feedEnabled={availability.feed}
      feedWriteEnabled={caps.feedWriteEnabled}
      researchEnabled={availability.researchRead}
      researchWriteEnabled={availability.researchWrite}
    />
  );
}
