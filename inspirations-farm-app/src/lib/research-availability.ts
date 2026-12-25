export interface ResearchAvailability {
  feed: boolean;
  research: boolean;
  researchRead: boolean;
  researchWrite: boolean;
  discoverEnabled: boolean;
}

export type DiscoverSection = "jobs" | "research";

export function workspaceCapabilities(env: Record<string, string | undefined> = process.env): {
  feedEnabled: boolean;
  feedWriteEnabled: boolean;
  researchEnabled: boolean;
  researchReadable: boolean;
  researchWritable: boolean;
} {
  const core = Boolean(env.FARM_CORE_BASE_URL);
  const feedEnabled = env.FARM_FEED_ENABLED === "1" && core;
  const feedWriteEnabled = feedEnabled && env.FARM_FEED_WRITE_ENABLED === "1" && Boolean(env.FARM_FEED_WRITE_TOKEN);
  const researchEnabled = env.FARM_RESEARCH_ENABLED === "1" && core;
  const researchReadable = researchEnabled && Boolean(env.FARM_RESEARCH_READ_TOKEN);
  const researchWritable = researchReadable && env.FARM_RESEARCH_WRITE_ENABLED === "1" && Boolean(env.FARM_RESEARCH_WRITE_TOKEN);
  return { feedEnabled, feedWriteEnabled, researchEnabled, researchReadable, researchWritable };
}

export function researchAvailability(input: {
  feedEnabled: boolean;
  researchEnabled: boolean;
  researchRead?: boolean;
  researchWrite?: boolean;
}): ResearchAvailability {
  const researchRead = input.researchEnabled && (input.researchRead ?? true);
  const researchWrite = researchRead && (input.researchWrite ?? false);
  return {
    feed: input.feedEnabled,
    research: researchRead,
    researchRead,
    researchWrite,
    discoverEnabled: input.feedEnabled || researchRead,
  };
}

export function resolveDiscoverSection(
  availability: ResearchAvailability,
  requested: string | null | undefined,
): DiscoverSection | null {
  if (requested === "research") return availability.researchRead ? "research" : null;
  if (requested === "jobs") return availability.feed ? "jobs" : null;
  if (requested !== null && requested !== undefined) return null;
  if (availability.feed) return "jobs";
  if (availability.researchRead) return "research";
  return null;
}

const SECTION_PARAMS: Record<DiscoverSection, string[]> = {
  jobs: ["view", "group", "intent", "sort", "q", "city", "unknownCity", "due", "item", "cursor"],
  research: ["view", "oid", "wid", "vid", "iid", "cursor", "returnTo"],
};

export function sectionHref(section: DiscoverSection, params: Record<string, string | undefined> = {}): string {
  const out = new URLSearchParams();
  for (const key of SECTION_PARAMS[section]) {
    const value = params[key];
    if (value === undefined || value === null || value === "") continue;
    const clipped = value.length > 256 ? value.slice(0, 256) : value;
    out.set(key, clipped);
  }
  if (section === "research") out.set("section", "research");
  const query = out.toString();
  return query ? `/discover?${query}` : "/discover";
}

export function cleanSectionParams(section: DiscoverSection, search: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SECTION_PARAMS[section]) {
    const values = search.getAll(key);
    if (values.length === 1 && values[0]) out[key] = values[0];
  }
  return out;
}
