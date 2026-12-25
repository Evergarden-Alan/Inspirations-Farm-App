export type ResearchViewId = "brief" | "active" | "later" | "saved" | "linked";

export interface ResearchQuery {
  view: ResearchViewId;
  oid: string | null;
  wid: string | null;
  vid: string | null;
  iid: string | null;
  cursor: string | null;
  mode: "deep" | "light" | null;
}

export const EMPTY_RESEARCH_QUERY: ResearchQuery = {
  view: "brief", oid: null, wid: null, vid: null, iid: null, cursor: null, mode: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VIEWS: ResearchViewId[] = ["brief", "active", "later", "saved", "linked"];

export function parseResearchQuery(params: URLSearchParams): ResearchQuery {
  const rawView = params.get("view");
  const view = rawView && VIEWS.includes(rawView as ResearchViewId) ? (rawView as ResearchViewId) : "brief";
  const pick = (key: string, pattern?: RegExp) => {
    const values = params.getAll(key);
    if (values.length !== 1) return null;
    const value = values[0];
    if (!value || value.length > 512) return null;
    if (pattern && !pattern.test(value)) return null;
    return value;
  };
  const wid = pick("wid", UUID);
  const vid = pick("vid", UUID);
  const iid = pick("iid", UUID);
  let oid = pick("oid", UUID);
  if (view === "linked" && oid === null && wid !== null) {
    // oid is still required by the API for linked view; reject malformed silently to brief.
    oid = null;
  }
  const rawMode = pick("mode");
  const mode = rawMode === "deep" || rawMode === "light" ? rawMode : null;
  return {
    view: view === "linked" && oid === null ? "brief" : view,
    oid: view === "linked" ? oid : null,
    wid, vid, iid,
    cursor: null,
    mode,
  };
}

export function researchPageUrl(query: ResearchQuery, cursor: string | null = null): string {
  const params = new URLSearchParams();
  params.set("view", query.view);
  if (query.view === "linked" && query.oid) params.set("oid", query.oid);
  if (cursor) params.set("cursor", cursor);
  return `/api/research?${params.toString()}`;
}

export function researchDetailUrl(wid: string, opts: { vid?: string | null; iid?: string | null; snapshot?: string | null } = {}): string {
  const params = new URLSearchParams();
  if (opts.vid) params.set("vid", opts.vid);
  if (opts.iid) params.set("iid", opts.iid);
  if (opts.snapshot) params.set("snapshot", opts.snapshot);
  const qs = params.toString();
  return `/api/research/works/${encodeURIComponent(wid)}${qs ? `?${qs}` : ""}`;
}

export function researchReceiptUrl(operationId: string): string {
  return `/api/research/operations/${encodeURIComponent(operationId)}`;
}

export function researchCommandUrl(): string {
  return "/api/research/commands";
}

export function mergePage(previous: { items: unknown[]; snapshot: string; next: string | null } | null, incoming: { items: unknown[]; snapshot: string; next: string | null }) {
  if (!previous) return incoming;
  if (previous.snapshot !== incoming.snapshot) return null;
  const seen = new Set((previous.items as Array<{ wid: string; vid: string }>).map((i) => `${i.wid}:${i.vid}`));
  const appended = (incoming.items as Array<{ wid: string; vid: string }>).filter((i) => !seen.has(`${i.wid}:${i.vid}`));
  return { ...incoming, items: [...previous.items, ...appended] };
}
