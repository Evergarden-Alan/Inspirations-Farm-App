export type Intent = "none" | "interested" | "investigate" | "intend_apply" | "not_now";
export type Group = "due" | "changed" | "fresh" | "later";
export type ReadState = "unread" | "read" | "later";
export type Delivery = "unknown" | "sent" | "failed" | "skipped";

export interface Batch {
  runId: string;
  seq: string;
  reportDay: string;
  importedAt: string;
  status: "complete" | "partial" | "failed";
  delivery: Delivery;
  ok: number | null;
  total: number | null;
  observed: number;
  inserted: number;
  revised: number;
  reported: number;
  issues: number;
}

export interface Job {
  itemId: string;
  sourceRevision: number;
  userRevision: number;
  saved: boolean;
  readState: ReadState;
  intent: Intent;
  briefGroup: Group | null;
  title: string;
  org: string;
  city: string | null;
  todayMention: boolean;
  firstSeenDate: string;
  deadlineKind: "date" | "long_term" | "until_filled" | "unknown";
  deadlineDate: string | null;
  changed: "earlier" | "later" | "other" | null;
  positionCount: number;
}

export interface FeedPage {
  asOfDay: string;
  snapshot: string;
  latest: Batch | null;
  lastUsableAt: string | null;
  todayMentions: number;
  savedDeadlineChanges: number;
  briefCounts: Record<Group, number> | null;
  matched: number;
  items: Job[];
  next: string | null;
}

export interface FeedDetail extends Job {
  asOfDay: string;
  snapshot: string;
  sourceUrl: string;
  verifiedAt: string | null;
  deadlineRaw: string | null;
  previousDeadlineRaw: string | null;
  changedOn: string | null;
  evidence: null | { reportDay: string; line: number; city: string | null; requirement: string | null };
  positions: Array<{ positionId: string; label: string; hasReference: boolean }>;
}

export interface FeedReceipt {
  operationId: string;
  itemId: string;
  appliedRevision: number;
  positionId: string | null;
}

function fail(): never {
  throw new Error("invalid_feed");
}

function field(x: unknown, keys: string[]): asserts x is Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x) || Object.keys(x).length !== keys.length) fail();
  for (const key of keys) if (!Object.hasOwn(x, key)) fail();
}

function str(x: unknown): asserts x is string {
  if (typeof x !== "string") fail();
}

function int(x: unknown, min = 0): asserts x is number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < min) fail();
}

function serialize(x: unknown): string {
  return JSON.stringify(x);
}

function validateJobShape(x: unknown, exact: boolean): Job {
  const keys = ["itemId", "sourceRevision", "userRevision", "saved", "readState", "intent", "briefGroup",
    "title", "org", "city", "todayMention", "firstSeenDate", "deadlineKind", "deadlineDate", "changed", "positionCount"];
  if (!x || typeof x !== "object" || Array.isArray(x)) fail();
  if (exact) field(x, keys);
  else for (const key of keys) if (!Object.hasOwn(x, key)) fail();
  const r = x as Record<string, unknown>;
  str(r.itemId);
  if (!/^[1-9][0-9]{0,18}$/.test(r.itemId)) fail();
  int(r.sourceRevision, 1); int(r.userRevision, 0);
  if (typeof r.saved !== "boolean" || typeof r.todayMention !== "boolean") fail();
  if (!["unread", "read", "later"].includes(r.readState as string)) fail();
  if (!["none", "interested", "investigate", "intend_apply", "not_now"].includes(r.intent as string)) fail();
  if (!(r.briefGroup === null || ["due", "changed", "fresh", "later"].includes(r.briefGroup as string))) fail();
  if (typeof r.title !== "string" || typeof r.org !== "string" || typeof r.firstSeenDate !== "string") fail();
  if (!(r.city === null || typeof r.city === "string")) fail();
  if (!["date", "long_term", "until_filled", "unknown"].includes(r.deadlineKind as string)) fail();
  if (!(r.deadlineDate === null || typeof r.deadlineDate === "string")) fail();
  if (!(r.changed === null || ["earlier", "later", "other"].includes(r.changed as string))) fail();
  int(r.positionCount, 0);
  return x as unknown as Job;
}

function validateJob(x: unknown): Job {
  return validateJobShape(x, true);
}

export function validateFeedPage(raw: unknown): FeedPage {
  field(raw, ["asOfDay", "snapshot", "latest", "lastUsableAt", "todayMentions", "savedDeadlineChanges",
    "briefCounts", "matched", "items", "next"]);
  const r = raw as Record<string, unknown>;
  str(r.asOfDay); str(r.snapshot);
  if (!(r.lastUsableAt === null || typeof r.lastUsableAt === "string")) fail();
  int(r.todayMentions, 0); int(r.savedDeadlineChanges, 0); int(r.matched, 0);
  if (!(r.next === null || typeof r.next === "string")) fail();
  if (r.latest !== null) {
    field(r.latest, ["runId", "seq", "reportDay", "importedAt", "status", "delivery", "ok", "total",
      "observed", "inserted", "revised", "reported", "issues"]);
    const b = r.latest as Record<string, unknown>;
    str(b.runId); str(b.seq); str(b.reportDay); str(b.importedAt);
    if (!["complete", "partial", "failed"].includes(b.status as string)) fail();
    if (!["unknown", "sent", "failed", "skipped"].includes(b.delivery as string)) fail();
    if (!(b.ok === null || typeof b.ok === "number")) fail();
    if (!(b.total === null || typeof b.total === "number")) fail();
    for (const key of ["observed", "inserted", "revised", "reported", "issues"]) int(b[key], 0);
  }
  if (r.briefCounts !== null) {
    field(r.briefCounts, ["due", "changed", "fresh", "later"]);
    const c = r.briefCounts as Record<string, unknown>;
    for (const key of ["due", "changed", "fresh", "later"]) int(c[key], 0);
  }
  if (!Array.isArray(r.items)) fail();
  r.items.forEach(validateJob);
  return raw as unknown as FeedPage;
}

export function validateFeedDetail(raw: unknown): FeedDetail {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail();
  const r = raw as Record<string, unknown>;
  const job = validateJobShape(raw, false);
  for (const key of ["asOfDay", "snapshot", "sourceUrl", "verifiedAt", "deadlineRaw", "previousDeadlineRaw", "changedOn", "evidence", "positions"]) {
    if (!Object.hasOwn(r, key)) fail();
  }
  if (typeof r.sourceUrl !== "string") fail();
  if (!(r.verifiedAt === null || typeof r.verifiedAt === "string")) fail();
  if (!(r.deadlineRaw === null || typeof r.deadlineRaw === "string")) fail();
  if (!(r.previousDeadlineRaw === null || typeof r.previousDeadlineRaw === "string")) fail();
  if (!(r.changedOn === null || typeof r.changedOn === "string")) fail();
  if (r.evidence !== null) {
    field(r.evidence, ["reportDay", "line", "city", "requirement"]);
    const e = r.evidence as Record<string, unknown>;
    str(e.reportDay); int(e.line, 0);
    if (!(e.city === null || typeof e.city === "string")) fail();
    if (!(e.requirement === null || typeof e.requirement === "string")) fail();
  }
  if (!Array.isArray(r.positions)) fail();
  for (const p of r.positions) {
    field(p, ["positionId", "label", "hasReference"]);
    const q = p as Record<string, unknown>;
    str(q.positionId); str(q.label);
    if (typeof q.hasReference !== "boolean") fail();
  }
  return { ...job, ...(raw as Record<string, unknown>) } as unknown as FeedDetail;
}

export function validateFeedReceipt(raw: unknown): FeedReceipt {
  field(raw, ["operationId", "itemId", "appliedRevision", "positionId"]);
  const r = raw as Record<string, unknown>;
  str(r.operationId); str(r.itemId); int(r.appliedRevision, 1);
  if (!(r.positionId === null || typeof r.positionId === "string")) fail();
  return raw as unknown as FeedReceipt;
}

export { serialize };
