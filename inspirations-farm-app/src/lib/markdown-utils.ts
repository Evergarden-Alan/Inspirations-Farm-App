/**
 * Pure Markdown parsing & manipulation utilities.
 *
 * No network, no GitHub, no business logic — just functions that take strings
 * (or parsed structures) and return strings/structures. Used by github.ts
 * (the data service) and directly by client components.
 */

import matter from "gray-matter";
import * as yaml from "js-yaml";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatter } from "micromark-extension-frontmatter";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import {
  addDurations,
  formatSecondsToMdDuration,
  parseDurationToSeconds,
} from "./focus-duration";

/**
 * gray-matter options that parse frontmatter with js-yaml's JSON_SCHEMA.
 * JSON_SCHEMA omits the `timestamp` type, so date-like values such as
 * `create: 2026-06-19 11:32:01` stay plain strings instead of being coerced
 * into Date objects (which would reinterpret Beijing time as UTC and corrupt
 * the field on round-trip). Use this for any matter() / matter.stringify()
 * round-trip that must preserve frontmatter verbatim.
 */
export const MATTER_OPTS = {
  engines: {
    yaml: {
      parse: (input: string) =>
        yaml.load(input, { schema: yaml.JSON_SCHEMA }) as object,
      stringify: (data: object) =>
        yaml.dump(data, { schema: yaml.JSON_SCHEMA, lineWidth: -1 }),
    },
  },
};

const LINK_RE = /\[\[(\d{4}-\d{2}-\d{2}-\d{6})(?:\|(.*?))?\]\]/;

// ── Types ──────────────────────────────────────────────

export interface ParsedMarkdown {
  frontmatter: Record<string, string | string[]>;
  body: string;
}

export interface InspirationPatch {
  time: string;   // "YYYY-MM-DD HH:mm" — full form after normalization
  content: string;
}

export interface DailyTask {
  id: number;
  parentId: number | null;
  text: string; // raw text after "- [ ] " for markdown reconstruction
  displayText: string; // text shown in the UI (alias or original)
  sourceIdeaId: string | null; // extracted from [[timestamp|alias]] or null
  done: boolean;
  indentLevel: number;
  indent: string;
  lineNumber: number;
  priority: string; // p0 | p1 | p2 | p3, default "p2"
  focusDuration: string | null; // extracted from ⏱️XhYYm marker, null if absent
  taskId: string | null; // UUID from trailing ^if-<uuid>, null for legacy tasks
}

export interface DailyTaskLocator {
  lineNumber: number;
  text: string;
  indent: string;
  indentLevel: number;
  parentText: string | null;
  parentOccurrence: number | null;
  occurrence: number;
  siblingCount: number;
  taskId: string | null;
}

export const TASK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** True for a task block-ID definition marker (` ^if-` at line start/after whitespace),
 *  not for an Obsidian reference inside a wiki link (`[[note#^if-uuid|alias]]`). */
export function hasTaskIdDefinitionMarker(text: string): boolean {
  return /(?<!\S)\^if-/i.test(text);
}

/** Validate one task line's definition markers. References preceded by `#` inside
 *  a wiki link are ignored; malformed, repeated, or non-trailing definitions fail. */
export function isValidTaskIdDefinition(line: string, taskId: string | null): boolean {
  const markers = line.match(/(?<!\S)\^if-/gi) ?? [];
  if (!taskId) return markers.length === 0;
  return (
    markers.length === 1 &&
    line.trimEnd().toLowerCase().endsWith(`^if-${taskId}`)
  );
}

export class DuplicateTaskIdError extends Error {
  readonly code = "DUPLICATE_TASK_ID";
  constructor(taskId: string) {
    super(`Duplicate task id: ${taskId}`);
    this.name = "DuplicateTaskIdError";
  }
}

export interface DailyNote {
  time: string; // HH:mm
  /** First line + continuation lines joined with "\n" (indent stripped).
   *  Continuations are indented non-blank lines — image embeds written by
   *  insertImageAfterDailyNote live here. */
  text: string;
  /** 0-based line of the "- **HH:mm**" bullet (parseTasks convention). */
  lineNumber: number;
  /** 0-based last line of the note block (bullet line if no continuations). */
  endLine: number;
}

/** Locates one specific note among possibly-duplicate time+text matches.
 *  `text` is the note's FIRST line only (not the joined continuation text). */
export interface DailyNoteAnchor {
  time: string;
  text: string;
  /** 0-based index among notes sharing the same time+text. */
  occurrence: number;
}

// ── Frontmatter (date-safe) ────────────────────────────

/** Parse frontmatter with the date-safe MATTER_OPTS (date-like values stay
 *  strings, not Date objects). Returns the frontmatter data object only. */
export function parseFrontmatter(raw: string): Record<string, unknown> {
  return matter(raw, MATTER_OPTS).data;
}

/** Update a single frontmatter field and re-serialize, preserving the body and
 *  all other fields verbatim. JSON_SCHEMA keeps date-like values (e.g.
 *  `create: 2026-06-19 11:32:01`) as strings across the round-trip. */
export function setFrontmatterField(
  raw: string,
  field: string,
  value: unknown
): string {
  const parsed = matter(raw, MATTER_OPTS);
  parsed.data[field] = value;
  return matter.stringify(parsed.content, parsed.data, MATTER_OPTS);
}

// ── Markdown parsing ───────────────────────────────────

/** Parse YAML frontmatter and body from a markdown string */
export function parseMarkdown(text: string): ParsedMarkdown {
  const { data, content } = matter(text, MATTER_OPTS);
  return { frontmatter: data as Record<string, string | string[]>, body: content.trim() };
}

/** Extract the first # heading text from a markdown body */
export function extractTitle(body: string): string {
  const root = parseMarkdownAst(body);
  const heading = root.children.find((child) => child.type === "heading" && child.depth === 1);
  return heading ? nodeText(heading as { value?: string; children?: unknown[] }).trim() : "";
}

/** Strip the first real H1 heading line from the body, ignoring code blocks. */
export function stripHeading(body: string): string {
  const root = parseMarkdownAst(body);
  const heading = root.children.find((child) => child.type === "heading" && child.depth === 1);
  const line = heading?.position?.start.line;
  if (!line) return body.trim();
  const lines = body.split("\n");
  lines.splice(line - 1, 1);
  return lines.join("\n").trim();
}

// ── Patch (追加记录) parsing ────────────────────────────

/**
 * Split an inspiration body at ## 追加记录.
 * Returns the content above the section and parsed patches from below it.
 * For HH:mm-only timestamps, the createdAt date is prepended.
 */
export function parseInspirationPatches(
  body: string,
  createdAt: string
): { content: string; patches: InspirationPatch[] } {
  const lines = body.split("\n");
  const root = parseMarkdownAst(body);
  // Locate ## 追加记录 via mdast (code-block- and frontmatter-safe).
  const headingLine = findHeadingLine(root, "追加记录"); // 1-based, -1 if absent

  if (headingLine === -1) {
    return { content: body, patches: [] };
  }

  const headingLine0 = headingLine - 1; // 0-based

  // Content is everything above the heading
  const content = lines.slice(0, headingLine0).join("\n").trim();

  // Section ends at the next heading of any depth (NOT at `---`).
  const endLine = findSectionEndLine(
    root,
    headingLine,
    { headingEnds: () => true, thematicBreakEnds: false },
    lines.length + 1
  );
  const sectionEnd0 = endLine - 1; // 0-based; === lines.length when EOF

  // Parse patch lines: - **[YYYY-MM-DD HH:mm]** text  or  - **[HH:mm]** text.
  // A timestamp bullet starts a new patch; every line after it — until the next
  // timestamp bullet or a new heading (sectionEnd) — is a continuation line
  // appended to that patch's content. Previously only the first line was
  // captured and the rest of a multi-line patch was silently dropped.
  const createdDate = createdAt.slice(0, 10); // "YYYY-MM-DD"
  const patchRe = /^-\s+\*\*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}|\d{2}:\d{2})\*\*\s+(.*)$/;

  // Accumulate raw lines per patch, then trim outer whitespace on finalisation
  // so trailing blank lines between patches don't leak into content while
  // internal blank lines and indentation are preserved.
  const rawPatches: { time: string; lines: string[] }[] = [];

  for (let i = headingLine0 + 1; i < sectionEnd0; i++) {
    const line = lines[i];
    const match = line.match(patchRe);
    if (match) {
      const rawTime = match[1];
      const fullTime =
        rawTime.length === 5 ? `${createdDate} ${rawTime}` : rawTime;
      rawPatches.push({ time: fullTime, lines: [match[2]] });
    } else if (rawPatches.length > 0) {
      // Continuation line — append to the most recent patch. Lines before the
      // first timestamp bullet are loose content and ignored (as before).
      rawPatches[rawPatches.length - 1].lines.push(line);
    }
  }

  const patches: InspirationPatch[] = rawPatches.map(({ time, lines }) => ({
    time,
    content: lines.join("\n").trim(),
  }));

  return { content, patches };
}

// ── Daily tasks ────────────────────────────────────────

function calcIndent(ws: string): { level: number; raw: string } {
  // Normalise tabs to 2 spaces so mixed whitespace (e.g. \t + spaces) is
  // handled correctly.  Then every 2 spaces = 1 indent level.
  const normalised = ws.replace(/\t/g, "  ");
  // Floor (not round) so a stray single space (0.5 of a level) doesn't count
  // as a full indent level — a 1-space indent isn't a real Markdown nesting
  // level. Tabs already normalise to 2 spaces, so whole-tab indents are
  // unaffected; only odd-space counts shift down by one level.
  return { level: Math.floor(normalised.length / 2), raw: ws };
}

export function parseTasks(markdown: string): DailyTask[] {
  const lines = markdown.split("\n");
  const tasks: DailyTask[] = [];
  let id = 0;

  // Build a set of line numbers that are inside fenced code blocks to skip them
  const codeLines = collectCodeLines(parseMarkdownAst(markdown));

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const line = lines[lineNum];

    // Skip lines inside fenced code blocks - a `- [ ]` in a code example is NOT a real task
    if (codeLines.has(lineNum + 1)) continue;

    // [ ] | [x] | [>] — '>' marks partially-done rollover tasks (kept as undone).
    // Bullet prefix accepts -, *, or + (all valid Markdown task-list markers).
    const match = line.match(/^(\s*)[-+*]\s*\[([ xX>])\]\s+(.*)$/);
    if (match) {
      const { level, raw } = calcIndent(match[1]);
      const metadata = parseTaskMetadata(match[3]);
      const rawText = metadata.content;

      // Parse [[timestamp|alias]] double-bracket link
      const linkMatch = rawText.match(LINK_RE);
      const sourceIdeaId = linkMatch ? linkMatch[1] : null;
      const displayText = linkMatch
        ? (linkMatch[2] || linkMatch[1])
        : rawText;

      tasks.push({
        id: id++,
        parentId: null,
        done: match[2].toLowerCase() === "x",
        text: match[3].trim(), // Keep original text with priority tag and duration
        displayText,
        sourceIdeaId,
        indentLevel: level,
        indent: raw,
        lineNumber: lineNum,
        priority: metadata.priority,
        focusDuration: metadata.focusDuration,
        taskId: metadata.taskId,
      });
    }
  }
  return inheritPriority(computeParents(tasks));
}

interface TaskMetadata {
  content: string;
  priority: string;
  priorityTag: string | null;
  focusDuration: string | null;
  taskId: string | null;
}

/** Parse supported trailing task metadata in either legacy order. */
function parseTaskMetadata(text: string): TaskMetadata {
  let content = text.trim();
  let priorityTag: string | null = null;
  let focusDuration: string | null = null;
  let taskId: string | null = null;

  // Obsidian block ID sits at the very end of the task metadata.
  const blockIdMatch = content.match(/\s+\^if-(\S+)\s*$/);
  if (blockIdMatch && TASK_ID_RE.test(blockIdMatch[1])) {
    taskId = blockIdMatch[1].toLowerCase();
    content = content.slice(0, blockIdMatch.index).trim();
  }

  // Repeating the scan lets both "#p1 ⏱️25m" and "⏱️25m #p1"
  // round-trip while serialization below always emits one canonical order.
  for (let i = 0; i < 2; i++) {
    const priorityMatch: RegExpMatchArray | null = priorityTag
      ? null
      : content.match(/\s+#(p[0-3])$/i);
    if (priorityMatch) {
      priorityTag = `#${priorityMatch[1].toLowerCase()}`;
      content = content.slice(0, priorityMatch.index).trim();
      continue;
    }

    const durationMatch: RegExpMatchArray | null = focusDuration
      ? null
      : content.match(/\s+⏱️(\d+h(?:\d{1,2}m)?|\d+m)$/);
    if (durationMatch) {
      focusDuration = durationMatch[1];
      content = content.slice(0, durationMatch.index).trim();
    }
  }

  return {
    content,
    priority: priorityTag?.slice(1) ?? "p2",
    priorityTag,
    focusDuration,
    taskId,
  };
}

/** Write, replace, or append a task's focus duration without changing adjacent lines. */
export function setTaskFocusDurationAtLine(
  content: string,
  lineIndex: number,
  duration: string,
  append = false
): string {
  const durationSeconds = parseDurationToSeconds(duration);
  if (durationSeconds === null) return content;

  const lines = content.split("\n");
  const line = lines[lineIndex];
  if (!line) return content;

  const match = line.match(/^(\s*[-+*]\s*\[[ xX>]\]\s+)(.*?)(\s*)$/);
  if (!match) return content;

  const metadata = parseTaskMetadata(match[2]);
  let nextDuration: string;
  try {
    nextDuration = append
      ? addDurations(metadata.focusDuration, durationSeconds)
      : formatSecondsToMdDuration(durationSeconds);
  } catch {
    return content;
  }
  const prioritySuffix = metadata.priorityTag ? ` ${metadata.priorityTag}` : "";
  const taskIdSuffix = metadata.taskId ? ` ^if-${metadata.taskId}` : "";
  lines[lineIndex] = `${match[1]}${metadata.content} ⏱️${nextDuration}${prioritySuffix}${taskIdSuffix}${match[3]}`;
  return lines.join("\n");
}

/** Build a locator that remains useful when line numbers shift after edits. */
export function appendTaskIdAtLine(content: string, lineIndex: number, taskId: string): string {
  if (!TASK_ID_RE.test(taskId)) return content;
  const lines = content.split("\n");
  const line = lines[lineIndex];
  if (!line) return content;
  const match = line.match(/^(\s*[-+*]\s*\[[ xX>]\]\s+)(.*?)(\s*)$/);
  if (!match) return content;
  const metadata = parseTaskMetadata(match[2]);
  if (metadata.taskId) return content;
  lines[lineIndex] = `${match[1]}${match[2]} ^if-${taskId.toLowerCase()}${match[3]}`;
  return lines.join("\n");
}

export function assertUniqueTaskIds(tasks: DailyTask[]): void {
  const seen = new Set<string>();
  for (const task of tasks) {
    if (!task.taskId) continue;
    if (seen.has(task.taskId)) throw new DuplicateTaskIdError(task.taskId);
    seen.add(task.taskId);
  }
}

function normalizedTaskText(task: Pick<DailyTask, "text"> | string): string {
  const text = typeof task === "string" ? task : task.text;
  return parseTaskMetadata(text).content;
}

function taskSiblings(tasks: DailyTask[], target: DailyTask): DailyTask[] {
  return tasks
    .filter((task) =>
      task.parentId === target.parentId &&
      task.indentLevel === target.indentLevel &&
      normalizedTaskText(task) === normalizedTaskText(target)
    )
    .sort((a, b) => a.lineNumber - b.lineNumber);
}

function taskOccurrence(tasks: DailyTask[], target: DailyTask): number {
  return taskSiblings(tasks, target).findIndex((task) => task.lineNumber === target.lineNumber);
}

function taskSiblingCount(tasks: DailyTask[], target: DailyTask): number {
  return taskSiblings(tasks, target).length;
}

/** Build a locator that remains useful when line numbers shift after edits. */
export function createTaskLocator(
  task: DailyTask,
  tasks: DailyTask[]
): DailyTaskLocator {
  const parent = task.parentId === null
    ? null
    : tasks.find((candidate) => candidate.id === task.parentId);

  return {
    lineNumber: task.lineNumber,
    text: normalizedTaskText(task),
    indent: task.indent,
    indentLevel: task.indentLevel,
    parentText: parent ? normalizedTaskText(parent) : null,
    parentOccurrence: parent ? taskOccurrence(tasks, parent) : null,
    occurrence: taskOccurrence(tasks, task),
    siblingCount: taskSiblingCount(tasks, task),
    taskId: task.taskId,
  };
}

/** Resolve a task strictly by taskId, or by exact legacy locator without nearest fallback. */
export function locateTask(
  tasks: DailyTask[],
  locator: DailyTaskLocator
): DailyTask | undefined {
  if (locator.taskId) {
    const matches = tasks.filter((task) => task.taskId === locator.taskId);
    return matches.length === 1 ? matches[0] : undefined;
  }

  const byId = new Map(tasks.map((task) => [task.id, task]));
  const locatorText = normalizedTaskText(locator.text);
  const locatorParentText = locator.parentText === null
    ? null
    : normalizedTaskText(locator.parentText);
  const locatorLevel = typeof locator.indentLevel === "number"
    ? locator.indentLevel
    : calcIndent(locator.indent).level;
  const matchesParent = (task: DailyTask) => {
    if (locatorParentText === null) return task.parentId === null;
    const parent = task.parentId === null ? undefined : byId.get(task.parentId);
    if (!parent || normalizedTaskText(parent) !== locatorParentText) return false;
    if (typeof locator.parentOccurrence === "number") {
      return taskOccurrence(tasks, parent) === locator.parentOccurrence;
    }
    return true;
  };
  const matchesText = (task: DailyTask) => normalizedTaskText(task) === locatorText;

  if (typeof locator.occurrence !== "number") {
    // Backward-compatible legacy locator: exact original line only, no nearest fallback.
    return tasks.find(
      (task) =>
        task.lineNumber === locator.lineNumber &&
        matchesText(task) &&
        task.indentLevel === locatorLevel &&
        matchesParent(task)
    );
  }

  const matches = tasks.filter(
    (task) =>
      matchesText(task) &&
      task.indentLevel === locatorLevel &&
      matchesParent(task) &&
      taskOccurrence(tasks, task) === locator.occurrence
  );
  if (matches.length !== 1) return undefined;
  if (typeof locator.siblingCount !== "number" || taskSiblingCount(tasks, matches[0]) !== locator.siblingCount) {
    return undefined;
  }
  return matches[0];
}

/** Assign parentId to each task based on indentLevel */
export function computeParents(tasks: DailyTask[]): DailyTask[] {
  const stack: { id: number; level: number }[] = [];
  for (const task of tasks) {
    while (stack.length > 0 && stack[stack.length - 1].level >= task.indentLevel) {
      stack.pop();
    }
    task.parentId = stack.length > 0 ? stack[stack.length - 1].id : null;
    stack.push({ id: task.id, level: task.indentLevel });
  }
  return tasks;
}

/**
 * Subtasks inherit parent priority if they don't explicitly specify one.
 * A subtask has explicit priority if its text ends with #p[0-3].
 */
function inheritPriority(tasks: DailyTask[]): DailyTask[] {
  const taskMap = new Map(tasks.map(t => [t.id, t]));

  for (const task of tasks) {
    if (task.parentId !== null) {
      const parent = taskMap.get(task.parentId);
      // Inherit if subtask has default p2 and no explicit #p tag in text
      if (parent && task.priority === "p2" && !parseTaskMetadata(task.text).priorityTag) {
        task.priority = parent.priority;
      }
    }
  }

  return tasks;
}

// ── Daily Notes (今日杂记) ────────────────────────────

/** Extract notes from the ## 今日杂记 section. Heading and section boundary
 *  are located via mdast (code-block- and frontmatter-safe). */
export function parseDailyNotes(content: string): DailyNote[] {
  const lines = content.split("\n");
  const root = parseMarkdownAst(content);
  // Locate ## 今日杂记 via mdast (code-block- and frontmatter-safe).
  const sectionStart = findHeadingLine(root, "今日杂记"); // 1-based, -1 if absent
  if (sectionStart === -1) return [];

  // Section ends at the next heading of any depth or `---` — an H2 sibling
  // (e.g. ## 行为记录 next to ## 今日杂记) must terminate the section, or its
  // content gets swallowed into the parse.
  const endLine = findSectionEndLine(
    root,
    sectionStart,
    { headingEnds: () => true, thematicBreakEnds: true },
    lines.length + 1
  );
  const sectionEnd0 = endLine - 1; // 0-based; === lines.length when EOF

  return scanDailyNotes(lines, sectionStart - 1, sectionEnd0).map(
    ({ time, firstText, continuations, lineNumber, endLine }) => ({
      time,
      text: [firstText, ...continuations].join("\n"),
      lineNumber,
      endLine,
    })
  );
}

/** Shape produced by scanDailyNotes — the single source of truth for both
 *  parseDailyNotes (public rendering) and insertImageAfterDailyNote (edits),
 *  so parsing and insertion can never disagree about note boundaries. */
interface ScannedDailyNote {
  time: string;
  /** Text of the "- **HH:mm**" bullet line itself (trimmed). */
  firstText: string;
  /** Indented continuation lines below the bullet (indent stripped). */
  continuations: string[];
  /** 0-based line of the bullet; endLine is the note block's last line. */
  lineNumber: number;
  endLine: number;
}

/** Scan the 今日杂记 section for timestamped notes and their continuations.
 *
 *  A note bullet (`- **HH:mm** text`) opens a note; an INDENTED non-blank line
 *  below it continues it (image embeds, multi-line bodies); a blank line or any
 *  column-0 line closes it. Column-0 plain bullets (AI planning notes etc.)
 *  are therefore never swallowed into the note above them. */
function scanDailyNotes(
  lines: string[],
  sectionStart0: number,
  sectionEnd0: number
): ScannedDailyNote[] {
  const noteRe = /^-\s+\*\*(\d{2}:\d{2})\*\*\s+(.*)$/;
  const notes: ScannedDailyNote[] = [];

  for (let i = sectionStart0 + 1; i < sectionEnd0; i++) {
    const match = lines[i].match(noteRe);
    if (!match) continue;

    const note: ScannedDailyNote = {
      time: match[1],
      firstText: match[2].trim(),
      continuations: [],
      lineNumber: i,
      endLine: i,
    };
    notes.push(note);

    let j = i + 1;
    while (j < sectionEnd0) {
      const line = lines[j];
      // Only an indented, non-blank line continues the note. (Checked on the
      // raw line so a "   " whitespace-only line counts as blank and closes.)
      if (line.trim() !== "" && /^\s/.test(line)) {
        note.continuations.push(line.trim());
        note.endLine = j;
        j++;
      } else {
        break;
      }
    }
    i = j - 1; // continue scanning after the note block
  }
  return notes;
}

/**
 * Insert an image embed line (`\t![[filename]]`) directly after a specific
 * note entry in the ## 今日杂记 section — after the note's LAST continuation
 * line, so a second image lands below the first and stays in the same block.
 *
 * The note is located by exact time + first-line text + occurrence index
 * (disambiguates duplicate entries). Returns null when the section or the
 * anchored note can't be found (caller maps that to a "refresh and retry"
 * error) — attach never auto-creates the section. Everything outside the
 * spliced line is preserved byte-for-byte.
 */
export function insertImageAfterDailyNote(
  content: string,
  anchor: DailyNoteAnchor,
  filename: string
): string | null {
  const lines = content.split("\n");
  const root = parseMarkdownAst(content);
  const sectionStart = findHeadingLine(root, "今日杂记"); // 1-based, -1 if absent
  if (sectionStart === -1) return null;

  const endLine = findSectionEndLine(
    root,
    sectionStart,
    { headingEnds: () => true, thematicBreakEnds: true },
    lines.length + 1
  );

  const matches = scanDailyNotes(lines, sectionStart - 1, endLine - 1).filter(
    (note) => note.time === anchor.time && note.firstText === anchor.text
  );
  const target = matches[anchor.occurrence];
  if (!target) return null;

  // Tab indent matches the journal's subtask convention; the embed stays part
  // of the note's list item so Obsidian renders it under the note text.
  lines.splice(target.endLine + 1, 0, `\t![[${filename}]]`);
  return lines.join("\n");
}

// ── AST-based section location (mdast) ──────────────────
//
// The insertion helpers below parse the document to an mdast tree ONLY to
// locate headings and section boundaries robustly. Fenced code blocks become
// `code` nodes (so a heading-like line inside one is never mistaken for a
// section heading), and YAML frontmatter becomes a single node (so YAML
// comments starting with `#` aren't either). The new line is then spliced
// into the raw string at the AST-derived line index, preserving the rest of
// the file byte-for-byte (tabs, `*`/`+` bullets, blank lines) — there is no
// full re-serialize, so no normalization side effects.

type MdastRoot = ReturnType<typeof fromMarkdown>;

/** Parse markdown to an mdast tree with YAML frontmatter parsed as a single
 *  node (its body isn't scanned for headings). Node positions are 1-based. */
export function parseMarkdownAst(content: string): MdastRoot {
  return fromMarkdown(content, {
    extensions: [frontmatter(["yaml"])],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"])],
  });
}

/** Concatenate the text content of a node (handles text inside headings). */
export function nodeText(node: { value?: string; children?: unknown[] }): string {
  if (typeof node.value === "string") return node.value;
  if (Array.isArray(node.children)) {
    return node.children
      .map((c) => nodeText(c as { value?: string; children?: unknown[] }))
      .join("");
  }
  return "";
}

/** 1-based start line of the first top-level heading whose text equals `title`
 *  (any depth). Returns -1 if not found. Code blocks and frontmatter are
 *  separate node types, so heading-like text inside them never matches. */
export function findHeadingLine(root: MdastRoot, title: string): number {
  for (const child of root.children) {
    if (child.type === "heading" && nodeText(child).trim() === title) {
      return child.position?.start.line ?? -1;
    }
  }
  return -1;
}

export interface SectionEndOptions {
  /** Whether a heading at the given depth ends the section. */
  headingEnds: (depth: number) => boolean;
  /** Whether a thematic break (`---`) ends the section. */
  thematicBreakEnds: boolean;
}

/** 1-based start line of the first top-level node after `afterLine` that ends
 *  the section (per `opts`). Returns `eofLine` if none. */
export function findSectionEndLine(
  root: MdastRoot,
  afterLine: number,
  opts: SectionEndOptions,
  eofLine: number
): number {
  for (const child of root.children) {
    const line = child.position?.start.line;
    if (line === undefined || line <= afterLine) continue;
    if (child.type === "thematicBreak" && opts.thematicBreakEnds) return line;
    if (child.type === "heading" && opts.headingEnds(child.depth)) return line;
  }
  return eofLine;
}

type AstNodeLike = {
  type?: string;
  position?: { start: { line: number }; end: { line: number } };
  children?: AstNodeLike[];
};

/** 1-based line numbers covered by any `code` node (fenced or indented), so
 *  line-based scans can avoid treating code-block content as tasks. Walks the
 *  whole tree (code can nest inside list items). */
export function collectCodeLines(root: MdastRoot): Set<number> {
  const codeLines = new Set<number>();
  const visit = (node: AstNodeLike): void => {
    if (node.type === "code" && node.position) {
      for (let l = node.position.start.line; l <= node.position.end.line; l++) {
        codeLines.add(l);
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(root as AstNodeLike);
  return codeLines;
}

export function collectCodeRanges(root: MdastRoot): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const visit = (node: AstNodeLike): void => {
    if (node.type === "code" && node.position) {
      ranges.push({ start: node.position.start.line, end: node.position.end.line });
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(root as AstNodeLike);
  return ranges;
}

export function findFenceRanges(lines: string[]): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^\s*(`{3,}|~{3,})/);
    if (!open) continue;
    const fence = open[1];
    const closeRe = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`);
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (closeRe.test(lines[j])) {
        end = j;
        break;
      }
    }
    if (end !== -1) {
      ranges.push({ start: i, end });
      i = end;
    }
  }
  return ranges;
}

// ── Markdown line manipulation ─────────────────────────

/** Append a patch line to the ## 追加记录 section of an inspiration body.
 *  If the section doesn't exist, create it at the end of the body.
 *
 *  The section is located via mdast (code-block- and frontmatter-safe); the
 *  patch line is spliced into the raw body, leaving everything else intact. */
export function appendInspirationPatchLine(
  body: string,
  patchLine: string
): string {
  const lines = body.split("\n");
  const root = parseMarkdownAst(body);
  const headingLine = findHeadingLine(root, "追加记录"); // 1-based, -1 if absent

  if (headingLine === -1) {
    // No section — append a new one at the end.
    return body.trimEnd() + `\n\n## 追加记录\n\n${patchLine}\n`;
  }

  // Section ends at the next heading of any depth (NOT at `---`).
  const endLine = findSectionEndLine(
    root,
    headingLine,
    { headingEnds: () => true, thematicBreakEnds: false },
    lines.length + 1
  );
  const headingStart = headingLine - 1; // 0-based
  let insertAt = endLine - 1; // 0-based; === lines.length when EOF
  while (insertAt > headingStart + 1 && lines[insertAt - 1].trim() === "") {
    insertAt--;
  }
  lines.splice(insertAt, 0, patchLine);
  return lines.join("\n");
}

/**
 * Insert a new subtask line into raw markdown content right after
 * the last existing subtask of the given parent task.
 *
 * @param content  Full raw markdown content
 * @param parentTask  The parent task under which to insert
 * @param subtaskText  Text for the new subtask
 * @returns Updated markdown content
 */
export function insertSubtaskLine(
  content: string,
  parentTask: DailyTask,
  subtaskText: string
): string {
  const lines = content.split("\n");
  const codeLines = collectCodeLines(parseMarkdownAst(content));
  const fenceRanges = findFenceRanges(lines);
  const subIndent = "\t".repeat(parentTask.indentLevel + 1);
  const newLine = `${subIndent}- [ ] ${subtaskText}`;
  let insertAt = parentTask.lineNumber;

  for (let i = parentTask.lineNumber + 1; i < lines.length; i++) {
    const range = fenceRanges.find((candidate) => candidate.start === i);
    if (range) {
      const indentMatch = lines[i].match(/^(\s*)/);
      const fenceLevel = calcIndent(indentMatch?.[1] ?? "").level;
      if (fenceLevel > parentTask.indentLevel) {
        insertAt = range.end;
        i = range.end;
        continue;
      }
      break;
    }
    const line = lines[i];
    if (codeLines.has(i + 1)) break;
    const match = line.match(/^(\s*)[-+*]\s*\[/);
    if (match) {
      const level = calcIndent(match[1]).level;
      if (level > parentTask.indentLevel) {
        insertAt = i;
      } else {
        break;
      }
    } else if (line.trim() === "") {
      continue;
    } else {
      break;
    }
  }

  lines.splice(insertAt + 1, 0, newLine);
  return lines.join("\n");
}

/**
 * Insert a new top-level task line into the "# 当日日程" section.
 *
 * The section is located via mdast (so a `# 当日日程` line inside a fenced code
 * block can't mis-locate it). The section ends at the next H1 heading or `---`.
 * The task line is spliced in before any trailing blank lines. Fallback:
 * append to end of file if the heading isn't found.
 */
export function insertIntoDailySection(
  content: string,
  taskLine: string
): string {
  const lines = content.split("\n");
  const root = parseMarkdownAst(content);
  const startLine = findHeadingLine(root, "当日日程"); // 1-based, -1 if absent

  // Fallback: append to end
  if (startLine === -1) {
    return content.trimEnd() + "\n" + taskLine + "\n";
  }

  // Section ends at the next heading of any depth or thematic break (`---`).
  const endLine = findSectionEndLine(
    root,
    startLine,
    { headingEnds: () => true, thematicBreakEnds: true },
    lines.length + 1
  );
  const sectionStart = startLine - 1; // 0-based
  let insertAt = endLine - 1; // 0-based; === lines.length when EOF
  while (insertAt > sectionStart + 1 && lines[insertAt - 1].trim() === "") {
    insertAt--;
  }

  lines.splice(insertAt, 0, taskLine);
  return lines.join("\n");
}

/**
 * Append a timestamped note line to the ## 今日杂记 section.
 * If the section doesn't exist, creates it after # 本日总结.
 *
 * Headings are located via mdast (code-block- and frontmatter-safe). The note
 * line is spliced into the raw content, leaving everything else intact.
 */
export function insertIntoDailyNotesSection(
  content: string,
  time: string,
  noteText: string
): string {
  const lines = content.split("\n");
  // Multi-line note (web Shift+Enter): the first line rides the bullet, the
  // rest land as tab-indented continuation lines — the same convention as
  // image embeds, and the only shape scanDailyNotes reads back as one note.
  // Blank lines collapse: a blank continuation would close the note block and
  // orphan everything below it.
  const [firstLine, ...continuations] = noteText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!firstLine) throw new RangeError("Note text is required");
  const noteLine = [
    `- **${time}** ${firstLine}`,
    ...continuations.map((line) => `\t${line}`),
  ].join("\n");
  const root = parseMarkdownAst(content);

  // 1) Try to find ## 今日杂记 (any heading level)
  const notesStartLine = findHeadingLine(root, "今日杂记"); // 1-based, -1 if absent

  if (notesStartLine === -1) {
    // Create the section after # 本日总结 (any heading level)
    const summaryStartLine = findHeadingLine(root, "本日总结"); // 1-based
    if (summaryStartLine === -1) {
      // Fallback: append to end
      return content.trimEnd() + "\n\n## 今日杂记\n\n" + noteLine + "\n";
    }
    const summaryStart = summaryStartLine - 1; // 0-based
    const summaryEndLine = findSectionEndLine(
      root,
      summaryStartLine,
      { headingEnds: () => true, thematicBreakEnds: true },
      lines.length + 1
    );
    let insertAt = summaryEndLine - 1; // 0-based; === lines.length at EOF
    while (insertAt > summaryStart + 1 && lines[insertAt - 1].trim() === "") {
      insertAt--;
    }
    lines.splice(insertAt, 0, "", "## 今日杂记", "", noteLine);
    return lines.join("\n");
  }

  // 2) 今日杂记 found — section ends at the next heading of any depth or
  // `---`, so a following sibling section never swallows new notes.
  const endLine = findSectionEndLine(
    root,
    notesStartLine,
    { headingEnds: () => true, thematicBreakEnds: true },
    lines.length + 1
  );
  const notesStart = notesStartLine - 1; // 0-based
  let insertAt = endLine - 1; // 0-based; === lines.length when EOF
  while (insertAt > notesStart + 1 && lines[insertAt - 1].trim() === "") {
    insertAt--;
  }

  lines.splice(insertAt, 0, noteLine);
  return lines.join("\n");
}

/**
 * Remove stale `%%TODO_PLACEHOLDER%%` markers. The diary template carries this
 * token as the rollover-injection point; when a journal is created from the
 * template without rollover tasks to inject (e.g. the web "create today" path,
 * or addNote/pushIdea creating a missing journal), the token must be stripped.
 * Drops a line that is only the placeholder, and removes the token inline
 * elsewhere. Also cleans any leftover tokens after a rollover injection.
 */
export function stripStalePlaceholder(content: string): string {
  return content
    .split("\n")
    .filter((line) => line.trim() !== "%%TODO_PLACEHOLDER%%")
    .map((line) => line.replace(/%%TODO_PLACEHOLDER%%/g, ""))
    .join("\n");
}

// ── Obsidian image embed rendering (provisional wikilink transform) ───────
//
// Obsidian `![[file.png]]` embeds aren't standard Markdown — remark parses them
// as plain text. This transform rewrites image embeds to standard `![alt](url)`
// pointing at the app's PIN-authed attachment proxy, so react-markdown renders
// them. The URL is relative (no scheme) so it passes rehype-sanitize's default
// schema; the custom img component fetches the bytes with x-app-pin at render
// time. Extension set must stay in sync with what /api/attachment will serve
// (png / jpeg / webp / gif).

/** File extensions the attachment proxy can serve (lowercase, no dot). */
const ATTACHMENT_IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif"];

/**
 * Rewrite Obsidian image embeds to standard Markdown images served by the
 * attachment proxy:
 *
 *   ![[Pasted image 20260913120000.png]]      → ![](/api/attachment?file=Pasted%20image%20…)
 *   ![[Assets/Sources/x.png|备注]]            → ![备注](/api/attachment?file=x.png)
 *
 * Code is respected on both block and inline level: fenced/indented code-block
 * lines are masked via the mdast tree, and inline code spans are masked with
 * placeholders, so `` `![[x.png]]` `` inside backticks stays verbatim. Anything
 * that isn't an image-typed embed (notes, PDFs, unknown extensions) is left
 * untouched. Idempotent: the output contains no image wikilinks.
 */
export function transformWikilinkImages(text: string): string {
  if (!text.includes("![[") || !text.includes("]]")) return text;

  const codeLines = collectCodeLines(parseMarkdownAst(text));

  const extGroup = ATTACHMENT_IMAGE_EXTS.join("|");
  const embedRe = new RegExp(
    `!\\[\\[([^\\]|]+?\\.(?:${extGroup}))(?:\\|([^\\]]*))?\\]\\]`,
    "gi" // extensions are case-insensitive; the name itself keeps its case
  );

  return text
    .split("\n")
    .map((line, index) => {
      if (codeLines.has(index + 1)) return line; // inside a code block

      // Mask arbitrary-length inline code spans so backticked embeds aren't rewritten.
      const spans: string[] = [];
      let masked = "";
      for (let i = 0; i < line.length; ) {
        if (line[i] !== "`") {
          masked += line[i++];
          continue;
        }
        let run = 0;
        while (line[i + run] === "`") run++;
        let search = i + run;
        let close = -1;
        while (search < line.length) {
          const idx = line.indexOf("`", search);
          if (idx === -1) break;
          let closingRun = 0;
          while (line[idx + closingRun] === "`") closingRun++;
          if (closingRun === run) {
            close = idx;
            break;
          }
          search = idx + closingRun;
        }
        if (close === -1) {
          masked += line.slice(i, i + run);
          i += run;
          continue;
        }
        spans.push(line.slice(i, close + run));
        masked += `\u0000${spans.length - 1}\u0000`;
        i = close + run;
      }

      const rewritten = masked.replace(embedRe, (_all, name: string, caption?: string) => {
        // Obsidian embeds may carry a vault path (`Assets/Sources/x.png`) —
        // the proxy takes the bare filename only.
        const base = name.trim().split("/").pop() ?? name.trim();
        const alt = (caption ?? "").trim();
        const encoded = encodeURIComponent(base)
          .replace(/\(/g, "%28")
          .replace(/\)/g, "%29");
        return `![${alt}](/api/attachment?file=${encoded})`;
      });

      return rewritten.replace(/\u0000(\d+)\u0000/g, (_m, i: string) =>
        spans[Number(i)] ?? ""
      );
    })
    .join("\n");
}
