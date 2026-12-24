/**
 * High-level read service for the Inspirations Farm CMS.
 *
 * All writes are handled by operation-engine/operation-definitions through
 * GraphQL createCommitOnBranch. This module only reads and parses repository
 * content via the low-level GitHub client (./github-client).
 */

import { parseBeijingTime } from "./time";
import { mapWithConcurrency } from "./bounded-map";
import {
  classifyReadError,
  logReadSummary,
  recordGitHubError,
  recordGitHubRequest,
  withReadMetrics,
} from "./read-metrics";
import {
  getConfig,
  githubFetch,
  githubFetchRaw,
  decodeBase64,
  type GitHubContentItem,
  type FileListItem,
} from "./github-client";
import {
  parseMarkdown,
  extractTitle,
  stripHeading,
  parseInspirationPatches,
  parseTasks,
  parseDailyNotes,
  type InspirationPatch,
  type DailyTask,
  type DailyNote,
} from "./markdown-utils";

// ── Re-export the pre-split public API (keeps external imports working) ──
export {
  GitHubApiError,
  GitHubConflictError,
  type GitHubContentItem,
  type FileListItem,
} from "./github-client";
export {
  parseMarkdown,
  extractTitle,
  stripHeading,
  parseInspirationPatches,
  parseTasks,
  createTaskLocator,
  locateTask,
  setTaskFocusDurationAtLine,
  computeParents,
  parseDailyNotes,
  insertSubtaskLine,
  insertIntoDailySection,
  insertIntoDailyNotesSection,
  insertImageAfterDailyNote,
  stripStalePlaceholder,
  transformWikilinkImages,
  type ParsedMarkdown,
  type InspirationPatch,
  type DailyTask,
  type DailyTaskLocator,
  type DailyNote,
  type DailyNoteAnchor,
} from "./markdown-utils";

// ── Types ──────────────────────────────────────────────

export interface InspirationItem {
  name: string;
  path: string;
  sha: string;
  id: string; // timestamp from filename, e.g. "2026-06-19-113201"
  title: string; // extracted from first # heading
  createdAt: string;
  status: string; // "active" | "completed" from frontmatter
  priority: string; // p0 | p1 | p2 | p3, default "p2"
  tags: string[]; // tag list, default []
  content: string; // body above ## 追加记录 (excluding the first # heading)
  patches?: InspirationPatch[]; // parsed from ## 追加记录 section
  parseError?: string;
}

export interface DailyJournal {
  exists: boolean;
  path?: string;
  sha?: string;
  content?: string;
  date?: string;
  tasks?: DailyTask[];
  notes?: DailyNote[];
}

// ── Helpers ────────────────────────────────────────────

function normalizeDateString(value: string): string {
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : value;
}

// ── Inspirations ───────────────────────────────────────

/** List files in the Inspirations/ directory */
export async function listInspirations(): Promise<FileListItem[]> {
  const { owner, repo, branch } = getConfig();
  const items = await githubFetch<GitHubContentItem[]>(
    `/repos/${owner}/${repo}/contents/Inspirations?ref=${encodeURIComponent(branch)}`
  );

  return items
    .filter((item) => item.type === "file")
    .map(({ name, path, sha, size }) => ({ name, path, sha, size }));
}

/** Fetch and decode a single file's raw text content from the repo */
export async function getFileContent(filePath: string, signal?: AbortSignal): Promise<string> {
  const { owner, repo, branch } = getConfig();

  if (filePath.includes("..") || filePath.startsWith("/")) {
    throw new Error(`Invalid file path: ${filePath}`);
  }

  const data = await githubFetch<{ content: string; encoding: string }>(
    `/repos/${owner}/${repo}/contents/${filePath}?ref=${encodeURIComponent(branch)}`,
    signal ? { signal } : {},
  );
  if (data.encoding !== "base64") {
    throw new Error(`Unexpected encoding: ${data.encoding}`);
  }
  return decodeBase64(data.content);
}

/** Fetch a file's raw bytes (serves private-repo media to the app via the
 *  attachment proxy route). */
export async function getRawFile(repoPath: string): Promise<ArrayBuffer> {
  const { owner, repo, branch } = getConfig();

  if (repoPath.includes("..") || repoPath.startsWith("/")) {
    throw new Error(`Invalid file path: ${repoPath}`);
  }

  return githubFetchRaw(`/repos/${owner}/${repo}/contents/${repoPath}?ref=${encodeURIComponent(branch)}`);
}

export function parseInspirationFile(
  file: { name: string; path: string; sha: string },
  raw: string,
): InspirationItem {
  try {
    const { frontmatter, body } = parseMarkdown(raw);
    const title = extractTitle(body);
    const createdAt = String(frontmatter.create ?? "") || file.name.replace(/\.md$/, "");
    const stripped = stripHeading(body);
    const { content, patches } = parseInspirationPatches(stripped, createdAt);
    const tagsRaw = frontmatter.tags;
    const tags: string[] = Array.isArray(tagsRaw)
      ? tagsRaw.filter((t: unknown) => typeof t === "string" && t.length > 0)
      : typeof tagsRaw === "string" && tagsRaw.length > 0 ? [tagsRaw] : [];
    return {
      name: file.name,
      path: file.path,
      sha: file.sha,
      id: file.name.replace(/\.md$/, ""),
      title: title || content.slice(0, 40),
      createdAt,
      status: String(frontmatter.status ?? "active"),
      priority: String(frontmatter.priority || "p2"),
      tags,
      content,
      patches: patches.length > 0 ? patches : undefined,
    };
  } catch (error) {
    return {
      name: file.name,
      path: file.path,
      sha: file.sha,
      id: file.name.replace(/\.md$/, ""),
      title: file.name,
      createdAt: file.name.replace(/\.md$/, ""),
      status: "active",
      priority: "p2",
      tags: [],
      content: "",
      parseError: error instanceof Error ? error.message : "Parse error",
    };
  }
}

export interface InspirationLoadOptions {
  concurrency?: number;
  perFileTimeoutMs?: number;
}

async function withTimeout<T>(
  start: (signal: AbortSignal) => Promise<T>,
  milliseconds: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const error = Object.assign(new Error("Read timed out"), { name: "TimeoutError" });
      controller.abort(error);
      reject(error);
    }, milliseconds);
  });
  const operation = Promise.resolve().then(() => start(controller.signal));
  operation.catch(() => undefined);
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (!timedOut) controller.abort();
  }
}

/** Load inspiration files with bounded concurrency; per-file failures remain
 *  visible as parseError items instead of failing the whole batch. */
export async function loadInspirationsFromFiles(
  files: FileListItem[],
  loadRaw: (path: string, signal?: AbortSignal) => Promise<string>,
  options: InspirationLoadOptions = {},
): Promise<InspirationItem[]> {
  const concurrency = options.concurrency ?? 8;
  const timeoutMs = options.perFileTimeoutMs ?? 8_000;
  return mapWithConcurrency(files, concurrency, async (file) => {
    try {
      const raw = await withTimeout((signal) => loadRaw(file.path, signal), timeoutMs);
      return parseInspirationFile(file, raw);
    } catch (error) {
      const category = classifyReadError(error);
      recordGitHubError(category);
      const base = file.name.replace(/\.md$/, "");
      return {
        name: file.name,
        path: file.path,
        sha: file.sha,
        id: base,
        title: file.name,
        createdAt: base,
        status: "active",
        priority: "p2",
        tags: [],
        content: "",
        parseError: category === "timeout" ? "Read timed out" : `Load failed: ${category}`,
      };
    }
  });
}

/** List inspirations with full content and parsed metadata. Bad files are
 *  returned with parseError instead of failing the whole batch. */
export async function listInspirationsWithContent(
  options: { includeCompleted?: boolean } & InspirationLoadOptions = {},
): Promise<InspirationItem[]> {
  const files = await listInspirations();

  const { result, summary } = await withReadMetrics(
    "listInspirations",
    files.length,
    async () => {
      recordGitHubRequest();
      return loadInspirationsFromFiles(files, getFileContent, {
        concurrency: options.concurrency ?? 8,
        perFileTimeoutMs: options.perFileTimeoutMs ?? 8_000,
      });
    },
  );
  logReadSummary(summary);

  const items = result
    .filter((item) => options.includeCompleted || item.status !== "completed")
    .sort(
      (a, b) => parseBeijingTime(b.createdAt).getTime() - parseBeijingTime(a.createdAt).getTime()
    );
  return items;
}

// ── Daily Journal ─────────────────────────────────────

/** Get or check existence of the daily journal for a given date */
export async function getDailyJournal(date: string): Promise<DailyJournal> {
  const { owner, repo, branch } = getConfig();
  const filePath = `Journal/Daily/${date}.md`;

  try {
    const data = await githubFetch<{
      sha: string;
      content: string;
      encoding: string;
    }>(`/repos/${owner}/${repo}/contents/${filePath}?ref=${encodeURIComponent(branch)}`);

    if (data.encoding !== "base64") {
      throw new Error(`Unexpected encoding: ${data.encoding}`);
    }
    const raw = decodeBase64(data.content).replace(/\r\n?/g, "\n");
    const { frontmatter } = parseMarkdown(raw);

    const tasks = parseTasks(raw);

    return {
      exists: true,
      path: filePath,
      sha: data.sha,
      content: raw,
      date: normalizeDateString(String(frontmatter.date ?? date)),
      tasks,
      notes: parseDailyNotes(raw),
    };
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes("404")) {
      return { exists: false };
    }
    console.warn("[daily-read] failed", { category: classifyReadError(err) });
    throw err;
  }
}

const DIARY_TEMPLATE_PATH =
  process.env.DIARY_TEMPLATE_PATH || "Templates/Diary_Template.md";

/** Load the daily-journal template with `date` substituted. Read-only. */
export async function loadDiaryTemplate(date: string): Promise<string> {
  try {
    const raw = await getFileContent(DIARY_TEMPLATE_PATH);
    return raw
      .replace(/\{\{DATE:YYYY-MM-DD\}\}/g, date)
      .replace(/\{\{date\}\}/g, date);
  } catch (err) {
    console.warn("[template-read] using fallback", { category: classifyReadError(err) });
    return [
      "---",
      "tags:",
      "  - diary",
      `date: ${date}`,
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
  }
}
