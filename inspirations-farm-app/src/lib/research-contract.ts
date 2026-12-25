export type ResearchStatus = "ok" | "partial" | "failed";
export type ResearchLevel = "citation" | "abstract" | "full";
export type ResearchItemStatus = "active" | "check" | "withdrawn";
export type ResearchMode = "deep" | "light" | "news";
export type ResearchReason = "direct" | "bridge" | "explore";
export type ResearchType = "preprint" | "conference" | "journal" | "review" | "news" | "other";
export type BlockKind = "fact" | "explanation" | "limit" | "question";
export type GuideOrigin = "source" | "rule" | "model" | "fixture";

export interface ResearchGuideMatch {
  id: string;
  label: string;
  priority: 1 | 2 | 3;
  paused: boolean;
}

export interface ResearchGuideRef {
  vid: string;
  locator: string;
}

export interface ResearchGuideBlock {
  kind: BlockKind;
  text: string;
  refs: ResearchGuideRef[];
}

export interface ResearchGuide {
  matches: ResearchGuideMatch[];
  modeReason: string;
  blocks: ResearchGuideBlock[];
  origin: GuideOrigin;
}

export interface ResearchPageItem {
  wid: string;
  vid: string;
  title: string;
  type: ResearchType;
  level: ResearchLevel;
  status: ResearchItemStatus;
  mode: ResearchMode;
  reason: ResearchReason;
  why: ResearchGuide | null;
  saved: boolean;
  later: boolean;
  stage: number;
  finished: boolean;
  revision: number;
}

export interface ResearchSourceStatus {
  source: string;
  status: ResearchStatus;
  accepted: number;
  rejected: number;
}

export interface ResearchLatest {
  day: string;
  status: ResearchStatus;
  sources: ResearchSourceStatus[];
}

export interface ResearchOptionRef {
  iid: string;
  day: string;
  seq?: number;
}

export interface ResearchPage {
  snapshot: string;
  latest: ResearchLatest | null;
  lastUsable: { iid: string; day: string } | null;
  issue: { iid: string; day: string; seq: number } | null;
  items: ResearchPageItem[];
  next: string | null;
}

export interface ResearchPayload {
  title: string;
  authors: string[];
  source: string;
  url: string | null;
  published: string | null;
  updated: string | null;
  type: ResearchType;
  review: "unknown" | "verified";
  abstract: string | null;
  rights: { display: boolean };
  locations: unknown[];
  language: string | null;
}

export interface ResearchVersionRef {
  vid: string;
  edition: string;
  revision: number;
  level: ResearchLevel;
  status: ResearchItemStatus;
}

export interface ResearchNote {
  text: string;
  locator: string;
}

export interface ResearchDetail {
  work: { wid: string; kind: "paper" | "news" };
  versions: ResearchVersionRef[];
  current: {
    vid: string;
    edition: string;
    revision: number;
    level: ResearchLevel;
    status: ResearchItemStatus;
    payload: ResearchPayload | null;
  };
  card: { iid: string; mode: ResearchMode; reason: ResearchReason; guide: ResearchGuide } | null;
  library: { revision: number; saved: boolean; later: boolean; mode: "deep" | "light" | null };
  reading: {
    vid: string;
    stage: number;
    lightDone: boolean;
    original: boolean;
    finished: boolean;
    notes: ResearchNote[];
  };
  links: Array<{ oid: string; kind: "topic" | "question"; label: string; revision: number }>;
}

export interface ResearchInterest {
  id: string;
  label: string;
  terms: string[];
  priority: 1 | 2 | 3;
  mode: "deep" | "light";
  paused: boolean;
}

export interface ResearchConfig {
  interests: ResearchInterest[];
  mix: [number, number, number];
  limit: number;
}

export interface ResearchPreferences {
  revision: number;
  config: ResearchConfig;
}

export interface ResearchObject {
  oid: string;
  kind: "topic" | "question";
  label: string;
  revision: number;
}

export interface ResearchObjects {
  items: ResearchObject[];
  next: string | null;
}

export interface ResearchReceipt {
  operationId: string;
  target: string;
  revision: number;
  action: string;
  appliedAt: string;
}

export interface ResearchCommand {
  operationId: string;
  target: string;
  expectedRevision: number;
  action: string;
  payload: Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const STATUSES = ["ok", "partial", "failed"];
const LEVELS = ["citation", "abstract", "full"];
const ITEM_STATUSES = ["active", "check", "withdrawn"];
const MODES = ["deep", "light", "news"];
const REASONS = ["direct", "bridge", "explore"];
const TYPES = ["preprint", "conference", "journal", "review", "news", "other"];
const BLOCK_KINDS = ["fact", "explanation", "limit", "question"];
const ORIGINS = ["source", "rule", "model", "fixture"];
const MAX_TEXT = 2000;
const MAX_LOCATOR = 120;

function fail(): never {
  throw new Error("invalid_research_contract");
}

function obj(x: unknown, keys: string[]): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) fail();
  const record = x as Record<string, unknown>;
  const actual = Object.keys(record);
  if (actual.length !== keys.length || keys.some((k) => !Object.hasOwn(record, k))) fail();
  return record;
}

function str(x: unknown, maxLen?: number, nonEmpty = true): string {
  if (typeof x !== "string") fail();
  if (nonEmpty && x.length === 0) fail();
  if (maxLen !== undefined && x.length > maxLen) fail();
  return x;
}

function uuid(x: unknown): string {
  if (typeof x !== "string" || !UUID.test(x)) fail();
  return x;
}

function int(x: unknown, min = 0, max?: number): number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < min || (max !== undefined && x > max)) fail();
  return x;
}

function bool(x: unknown): boolean {
  if (typeof x !== "boolean") fail();
  return x;
}

function guide(x: unknown, allowedVids?: Set<string>): ResearchGuide {
  const g = obj(x, ["matches", "modeReason", "blocks", "origin"]);
  if (!Array.isArray(g.matches) || g.matches.length > 64) fail();
  for (const item of g.matches) {
    const m = obj(item, ["id", "label", "priority", "paused"]);
    uuid(m.id);
    str(m.label, 80);
    int(m.priority, 1, 3);
    bool(m.paused);
  }
  str(g.modeReason, 32);
  if (typeof g.origin !== "string" || !ORIGINS.includes(g.origin)) fail();
  if (!Array.isArray(g.blocks)) fail();
  for (const block of g.blocks) {
    const b = obj(block, ["kind", "text", "refs"]);
    if (typeof b.kind !== "string" || !BLOCK_KINDS.includes(b.kind)) fail();
    str(b.text, MAX_TEXT);
    if (!Array.isArray(b.refs)) fail();
    if (b.kind === "fact" && b.refs.length === 0) fail();
    for (const ref of b.refs) {
      const r = obj(ref, ["vid", "locator"]);
      uuid(r.vid);
      if (allowedVids && !allowedVids.has(r.vid as string)) fail();
      str(r.locator, MAX_LOCATOR, false);
    }
  }
  return g as unknown as ResearchGuide;
}

function pageItem(x: unknown): void {
  const item = obj(x, ["wid", "vid", "title", "type", "level", "status", "mode", "reason", "why",
    "saved", "later", "stage", "finished", "revision"]);
  uuid(item.wid);
  uuid(item.vid);
  str(item.title, 512, false);
  if (typeof item.type !== "string" || !TYPES.includes(item.type)) fail();
  if (typeof item.level !== "string" || !LEVELS.includes(item.level)) fail();
  if (typeof item.status !== "string" || !ITEM_STATUSES.includes(item.status)) fail();
  if (typeof item.mode !== "string" || !MODES.includes(item.mode)) fail();
  if (item.reason !== null) {
    if (typeof item.reason !== "string" || !REASONS.includes(item.reason)) fail();
  }
  if (item.why !== null) guide(item.why, new Set([item.vid as string]));
  bool(item.saved);
  bool(item.later);
  int(item.stage, 0, 6);
  bool(item.finished);
  int(item.revision, 0);
}

export function validateResearchPage(data: unknown): ResearchPage {
  const page = obj(data, ["snapshot", "latest", "lastUsable", "issue", "items", "next"]);
  if (typeof page.snapshot !== "string" || !SHA.test(page.snapshot)) fail();
  if (page.latest !== null) {
    const latest = obj(page.latest, ["day", "status", "sources"]);
    str(latest.day, 10);
    if (typeof latest.status !== "string" || !STATUSES.includes(latest.status)) fail();
    if (!Array.isArray(latest.sources) || latest.sources.length > 32) fail();
    for (const source of latest.sources) {
      const s = obj(source, ["source", "status", "accepted", "rejected"]);
      str(s.source, 40);
      if (typeof s.status !== "string" || !STATUSES.includes(s.status)) fail();
      int(s.accepted);
      int(s.rejected);
    }
  }
  if (page.lastUsable !== null) {
    const target = obj(page.lastUsable, ["iid", "day"]);
    uuid(target.iid);
    str(target.day, 10);
  }
  if (page.issue !== null) {
    const issue = obj(page.issue, ["iid", "day", "seq"]);
    uuid(issue.iid);
    str(issue.day, 10);
    int(issue.seq, 1);
  }
  if (!Array.isArray(page.items)) fail();
  for (const item of page.items) pageItem(item);
  if (page.next !== null) str(page.next, 512);
  return page as unknown as ResearchPage;
}

export function validateResearchDetail(data: unknown): ResearchDetail {
  const d = obj(data, ["work", "versions", "current", "card", "library", "reading", "links"]);
  const work = obj(d.work, ["wid", "kind"]);
  uuid(work.wid);
  if (work.kind !== "paper" && work.kind !== "news") fail();
  if (!Array.isArray(d.versions) || d.versions.length > 500) fail();
  const allowed = new Set<string>();
  for (const version of d.versions) {
    const v = obj(version, ["vid", "edition", "revision", "level", "status"]);
    allowed.add(uuid(v.vid));
    str(v.edition, 256);
    int(v.revision, 1);
    if (typeof v.level !== "string" || !LEVELS.includes(v.level)) fail();
    if (typeof v.status !== "string" || !ITEM_STATUSES.includes(v.status)) fail();
  }
  const current = obj(d.current, ["vid", "edition", "revision", "level", "status", "payload"]);
  if (!allowed.has(uuid(current.vid))) fail();
  if (typeof current.level !== "string" || !LEVELS.includes(current.level)) fail();
  if (typeof current.status !== "string" || !ITEM_STATUSES.includes(current.status)) fail();
  if (current.payload !== null) {
    const payload = obj(current.payload, ["title", "authors", "source", "url", "published", "updated",
      "type", "review", "abstract", "rights", "locations", "language"]);
    str(payload.title, 512);
    if (!Array.isArray(payload.authors) || payload.authors.length > 20) fail();
    for (const author of payload.authors) str(author, 256);
    str(payload.source, 40);
    if (payload.url !== null) {
      if (typeof payload.url !== "string" || payload.url.length > 2048 || !payload.url.startsWith("https://")) fail();
    }
    for (const key of ["published", "updated"]) {
      if (payload[key] !== null) str(payload[key], 32);
    }
    if (typeof payload.type !== "string" || !TYPES.includes(payload.type)) fail();
    if (payload.review !== "unknown" && payload.review !== "verified") fail();
    if (payload.abstract !== null) str(payload.abstract, 20000);
    const rights = obj(payload.rights, ["display"]);
    bool(rights.display);
    if (!Array.isArray(payload.locations)) fail();
    if (payload.language !== null) str(payload.language, 32);
  }
  if (d.card !== null) {
    const card = obj(d.card, ["iid", "mode", "reason", "guide"]);
    uuid(card.iid);
    if (typeof card.mode !== "string" || !MODES.includes(card.mode)) fail();
    if (typeof card.reason !== "string" || !REASONS.includes(card.reason)) fail();
    guide(card.guide, allowed);
  }
  const library = obj(d.library, ["revision", "saved", "later", "mode"]);
  int(library.revision, 0);
  bool(library.saved);
  bool(library.later);
  if (library.mode !== null && library.mode !== "deep" && library.mode !== "light") fail();
  const reading = obj(d.reading, ["vid", "stage", "lightDone", "original", "finished", "notes"]);
  if (!allowed.has(uuid(reading.vid))) fail();
  int(reading.stage, 0, 6);
  bool(reading.lightDone);
  bool(reading.original);
  bool(reading.finished);
  if (!Array.isArray(reading.notes) || reading.notes.length !== 6) fail();
  for (const note of reading.notes) {
    const n = obj(note, ["text", "locator"]);
    str(n.text, MAX_TEXT, false);
    str(n.locator, MAX_LOCATOR, false);
  }
  if (!Array.isArray(d.links) || d.links.length > 100) fail();
  for (const link of d.links) {
    const l = obj(link, ["oid", "kind", "label", "revision"]);
    uuid(l.oid);
    if (l.kind !== "topic" && l.kind !== "question") fail();
    str(l.label, 120);
    int(l.revision, 1);
  }
  return d as unknown as ResearchDetail;
}

export function validateResearchPreferences(data: unknown): ResearchPreferences {
  const p = obj(data, ["revision", "config"]);
  int(p.revision, 0);
  const config = obj(p.config, ["interests", "mix", "limit"]);
  if (!Array.isArray(config.interests) || config.interests.length > 64) fail();
  for (const item of config.interests) {
    const i = obj(item, ["id", "label", "terms", "priority", "mode", "paused"]);
    uuid(i.id);
    str(i.label, 80);
    if (!Array.isArray(i.terms) || i.terms.length < 1 || i.terms.length > 12) fail();
    for (const term of i.terms) str(term, 80);
    int(i.priority, 1, 3);
    if (i.mode !== "deep" && i.mode !== "light") fail();
    bool(i.paused);
  }
  if (!Array.isArray(config.mix) || config.mix.length !== 3) fail();
  let total = 0;
  for (const part of config.mix) total += int(part, 0, 100);
  if (total !== 100) fail();
  int(config.limit, 1, 30);
  return p as unknown as ResearchPreferences;
}

export function validateResearchObjects(data: unknown): ResearchObjects {
  const o = obj(data, ["items", "next"]);
  if (!Array.isArray(o.items) || o.items.length > 30) fail();
  for (const item of o.items) {
    const i = obj(item, ["oid", "kind", "label", "revision"]);
    uuid(i.oid);
    if (i.kind !== "topic" && i.kind !== "question") fail();
    str(i.label, 120);
    int(i.revision, 1);
  }
  if (o.next !== null) str(o.next, 512);
  return o as unknown as ResearchObjects;
}

export function validateResearchReceipt(data: unknown): ResearchReceipt {
  const r = obj(data, ["operationId", "target", "revision", "action", "appliedAt"]);
  uuid(r.operationId);
  str(r.target, 128);
  int(r.revision, 1);
  str(r.action, 32);
  str(r.appliedAt, 32);
  return r as unknown as ResearchReceipt;
}

const WORK_ACTIONS = ["setFlags", "setMode", "setLink", "checkpoint", "setStage", "setLightDone", "setOriginal", "setFinished"];
const ACTIONS_BY_FAMILY: Record<string, string[]> = {
  preferences: ["replacePreferences"],
  object: ["createObject", "renameObject"],
  work: WORK_ACTIONS,
};

function validText(value: unknown, min: number, max: number): string {
  if (typeof value !== "string") fail();
  const trimmed = value.normalize("NFC").trim();
  if (trimmed.length < min || trimmed.length > max) fail();
  for (const ch of trimmed) {
    const category = /\p{C}/u.test(ch);
    if (category) fail();
  }
  return trimmed;
}

function validConfig(value: unknown): ResearchConfig {
  const config = obj(value, ["interests", "mix", "limit"]);
  if (!Array.isArray(config.interests) || config.interests.length > 64) fail();
  const ids = new Set<string>();
  const labels = new Set<string>();
  for (const item of config.interests) {
    const i = obj(item, ["id", "label", "terms", "priority", "mode", "paused"]);
    const id = uuid(i.id);
    if (ids.has(id.toLowerCase())) fail();
    ids.add(id.toLowerCase());
    const label = validText(i.label, 1, 80);
    const folded = label.normalize("NFKC").toLowerCase();
    if (labels.has(folded)) fail();
    labels.add(folded);
    if (!Array.isArray(i.terms) || i.terms.length < 1 || i.terms.length > 12) fail();
    for (const term of i.terms) validText(term, 1, 80);
    int(i.priority, 1, 3);
    if (i.mode !== "deep" && i.mode !== "light") fail();
    bool(i.paused);
  }
  if (!Array.isArray(config.mix) || config.mix.length !== 3) fail();
  let total = 0;
  for (const part of config.mix) total += int(part, 0, 100);
  if (total !== 100) fail();
  int(config.limit, 1, 30);
  return config as unknown as ResearchConfig;
}

export function validateResearchCommand(data: unknown): ResearchCommand {
  const c = obj(data, ["operationId", "target", "expectedRevision", "action", "payload"]);
  uuid(c.operationId);
  if (typeof c.target !== "string") fail();
  let family: "preferences" | "object" | "work";
  let ident: string | null = null;
  if (c.target === "preferences") {
    family = "preferences";
  } else if (c.target.startsWith("object:")) {
    family = "object";
    ident = c.target.slice("object:".length);
    uuid(ident);
  } else if (c.target.startsWith("work:")) {
    family = "work";
    ident = c.target.slice("work:".length);
    uuid(ident);
  } else {
    fail();
  }
  const action = c.action;
  if (typeof action !== "string" || !ACTIONS_BY_FAMILY[family].includes(action)) fail();
  int(c.expectedRevision, 0, 2 ** 53);
  const payload = c.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail();
  const p = payload as Record<string, unknown>;
  if (family === "preferences") {
    obj(p, ["config"]);
    validConfig(p.config);
  } else if (family === "object") {
    if (action === "createObject") {
      obj(p, ["kind", "label"]);
      if (p.kind !== "topic" && p.kind !== "question") fail();
      validText(p.label, 1, 120);
    } else {
      obj(p, ["label"]);
      validText(p.label, 1, 120);
    }
  } else if (action === "setFlags") {
    obj(p, ["saved", "later"]);
    bool(p.saved);
    bool(p.later);
  } else if (action === "setMode") {
    obj(p, ["mode"]);
    if (p.mode !== "deep" && p.mode !== "light" && p.mode !== null) fail();
  } else if (action === "setLink") {
    obj(p, ["vid", "oid", "linked"]);
    uuid(p.vid);
    uuid(p.oid);
    bool(p.linked);
  } else if (action === "checkpoint") {
    obj(p, ["vid", "stage", "text", "locator"]);
    uuid(p.vid);
    int(p.stage, 1, 6);
    if (typeof p.text !== "string" || p.text.length > MAX_TEXT) fail();
    if (typeof p.locator !== "string" || p.locator.length > MAX_LOCATOR) fail();
  } else if (action === "setStage") {
    obj(p, ["vid", "stage"]);
    uuid(p.vid);
    int(p.stage, 0, 6);
  } else {
    obj(p, ["vid", "value"]);
    uuid(p.vid);
    bool(p.value);
  }
  return c as unknown as ResearchCommand;
}
