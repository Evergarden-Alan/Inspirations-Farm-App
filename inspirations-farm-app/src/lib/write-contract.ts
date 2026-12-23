import { createHash } from "node:crypto";
import * as yaml from "js-yaml";

import { MAX_FILE_BYTES, getAttachmentsDir, isSafeAttachmentFilename } from "./attachments";
import { stripStalePlaceholder } from "./markdown-utils";

export const MAX_CONTENT_LENGTH = 10000;
export const MAX_TASK_TEXT_LENGTH = 2000;
export const MAX_PATCH_LENGTH = 10000;
export const MAX_DAILY_DOCUMENT_BYTES = 256 * 1024;
export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 50;
export const MAX_SYNC_IDEAS = 100;
export const OPERATION_BODY_MAX_BYTES = 4_500_000;
const MAX_BASE64_IMAGE_CHARS = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 64;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEA_ID_RE = /^\d{4}-\d{2}-\d{2}-\d{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA_RE = /^[0-9a-f]{40}$/;

export class OperationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "OperationError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isValidOperationId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isValidIdeaId(value: unknown): value is string {
  return typeof value === "string" && IDEA_ID_RE.test(value) && isValidCalendarDate(value.slice(0, 10));
}

export function isValidTaskId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isValidStatus(value: unknown): value is "active" | "completed" {
  return value === "active" || value === "completed";
}

export function isValidPriority(value: unknown): value is "p0" | "p1" | "p2" | "p3" {
  return value === "p0" || value === "p1" || value === "p2" || value === "p3";
}

export function normalizeTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new OperationError(400, "INVALID_TAGS", "tags must be an array");
  if (value.length > MAX_TAGS) throw new OperationError(400, "TOO_MANY_TAGS", "Too many tags");
  return value.map((tag) => {
    if (typeof tag !== "string") throw new OperationError(400, "INVALID_TAG", "Invalid tag");
    const trimmed = tag.trim();
    if (!trimmed || trimmed.length > MAX_TAG_LENGTH) {
      throw new OperationError(400, "INVALID_TAG", "Invalid tag length");
    }
    return trimmed;
  });
}

export function requireString(value: unknown, field: string, maxLength = MAX_CONTENT_LENGTH): string {
  if (typeof value !== "string") throw new OperationError(400, "INVALID_INPUT", `${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new OperationError(400, "INVALID_INPUT", `${field} is required`);
  if (trimmed.length > maxLength) throw new OperationError(400, "TOO_LONG", `${field} is too long`);
  return trimmed;
}

export function requireDate(value: unknown): string {
  if (!isValidCalendarDate(value)) throw new OperationError(400, "INVALID_DATE", "Invalid calendar date");
  return value;
}

export function requireIdeaId(value: unknown): string {
  if (!isValidIdeaId(value)) throw new OperationError(400, "INVALID_IDEA_ID", "Invalid idea id");
  return value;
}

export function requireBaseRevision(value: unknown): string {
  if (typeof value !== "string" || !SHA_RE.test(value)) {
    throw new OperationError(400, "INVALID_BASE_REVISION", "Invalid base revision");
  }
  return value;
}

export function dailyPath(date: string): string {
  return `Journal/Daily/${requireDate(date)}.md`;
}

export function inspirationPath(ideaId: string): string {
  return `Inspirations/${requireIdeaId(ideaId)}.md`;
}

export function templatePath(): string {
  return process.env.DIARY_TEMPLATE_PATH || "Templates/Diary_Template.md";
}

export function attachmentPath(filename: string, dir = getAttachmentsDir()): string {
  if (!isSafeAttachmentFilename(filename)) throw new OperationError(400, "INVALID_FILENAME", "Invalid filename");
  return `${dir}/${filename}`;
}

const FALLBACK_DIARY_TEMPLATE = [
  "---",
  "tags:",
  "  - diary",
  "date: {{date}}",
  "---",
  "",
  "# 近期计划",
  "",
  "",
  "",
  "---",
  "",
  "# 当日日程",
  "",
  "",
  "---",
  "",
  "# 本日总结",
  "",
  "## 今日杂记",
  "",
  "",
].join("\n");

export function buildDailyTemplate(date: string, template?: string | null): string {
  const safeDate = requireDate(date);
  const source = template ?? FALLBACK_DIARY_TEMPLATE;
  const replaced = source
    .replace(/\{\{DATE:YYYY-MM-DD\}\}/g, safeDate)
    .replace(/\{\{date\}\}/g, safeDate);
  return stripStalePlaceholder(replaced);
}

export function safeWikiAlias(title: string): string {
  return title
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "｜")
    .replace(/\]\]/g, "] ]")
    .trim();
}

export function buildWikiLink(ideaId: string, title: string): string {
  const safeId = requireIdeaId(ideaId);
  const alias = safeWikiAlias(title);
  return alias ? `[[${safeId}|${alias}]]` : `[[${safeId}]]`;
}

export function buildInspirationMarkdown(input: {
  content: string;
  priority: string;
  tags: string[];
  createdAt: string;
}): string {
  const frontmatter = yaml.dump(
    {
      type: "inspiration",
      status: "active",
      create: input.createdAt,
      priority: input.priority,
      tags: input.tags,
    },
    { schema: yaml.JSON_SCHEMA, lineWidth: -1 },
  );
  return `---\n${frontmatter}---\n\n# ${input.content}`;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((result, key) => {
        result[key] = stableValue(record[key]);
        return result;
      }, {});
  }
  return value;
}

export function canonicalDigest(input: {
  kind: string;
  targetDate?: string | null;
  targetId?: string | null;
  baseRevision?: string | null;
  payload: unknown;
}): string {
  const canonical = {
    kind: input.kind,
    targetDate: input.targetDate ?? null,
    targetId: input.targetId ?? null,
    baseRevision: input.baseRevision ?? null,
    payload: stableValue(input.payload),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function assertBase64ImageSize(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new OperationError(400, "INVALID_IMAGE", "Image bytes are required");
  }
  if (value.length > MAX_BASE64_IMAGE_CHARS) {
    throw new OperationError(413, "IMAGE_TOO_LARGE", "Image is too large");
  }
  return value;
}
