import { randomUUID } from "node:crypto";

import { getBeijingDateTimeString, getBeijingTimestamp } from "./beijing-time";
import {
  EXT_BY_TYPE,
  MAX_FILE_BYTES,
  generateAttachmentFilename,
  getAttachmentsDir,
  sniffImageType,
} from "./attachments";
import { cascadeSetAtLine, deleteTaskSubtreeAtLine } from "./cascade";
import { applyFocusSessionDurations, FocusSessionApplyError } from "./focus-session";
import { dailySections } from "./daily-sections";
import { gitBlobOid, type RepoSnapshot } from "./github-graphql";
import {
  appendInspirationPatchLine,
  appendTaskIdAtLine,
  assertUniqueTaskIds,
  DuplicateTaskIdError,
  extractTitle,
  hasTaskIdDefinitionMarker,
  insertImageAfterDailyNote,
  insertIntoDailyNotesSection,
  insertIntoDailySection,
  insertSubtaskLine,
  isValidTaskIdDefinition,
  locateTask,
  parseMarkdown,
  parseTasks,
  setFrontmatterField,
  type DailyTask,
  type DailyTaskLocator,
} from "./markdown-utils";
import type { OperationDefinition, OperationKind, OperationRequest } from "./operation-engine";
import {
  MAX_CONTENT_LENGTH,
  MAX_DAILY_DOCUMENT_BYTES,
  MAX_PATCH_LENGTH,
  MAX_SYNC_IDEAS,
  MAX_TASK_TEXT_LENGTH,
  OperationError,
  assertBase64ImageSize,
  attachmentPath,
  buildDailyTemplate,
  buildInspirationMarkdown,
  buildWikiLink,
  dailyPath,
  inspirationPath,
  isValidIdeaId,
  isValidPriority,
  isValidStatus,
  isValidTaskId,
  normalizeTags,
  requireBaseRevision,
  requireDate,
  requireIdeaId,
  requireString,
  templatePath,
} from "./write-contract";

function textAddition(path: string, text: string) {
  return { path, contentsBase64: Buffer.from(text, "utf8").toString("base64") };
}

function payloadObject(request: OperationRequest): Record<string, unknown> {
  if (!request.payload || typeof request.payload !== "object" || Array.isArray(request.payload)) {
    throw new OperationError(400, "INVALID_PAYLOAD", "payload must be an object");
  }
  return request.payload as Record<string, unknown>;
}

function readDaily(snapshot: RepoSnapshot, date: string) {
  const path = dailyPath(date);
  const file = snapshot.files.get(path);
  if (file) return { path, file, content: file.text };
  const template = snapshot.files.get(templatePath())?.text ?? null;
  return { path, file: null, content: buildDailyTemplate(date, template) };
}

function requireRevisionForExisting(file: { oid: string } | undefined, request: OperationRequest): void {
  if (file && !request.baseRevision) {
    throw new OperationError(400, "BASE_REVISION_REQUIRED", "baseRevision is required for existing files");
  }
  if (!file && request.baseRevision) {
    throw new OperationError(409, "STALE_REVISION", "Target does not exist");
  }
  if (file && request.baseRevision !== file.oid) {
    throw new OperationError(409, "STALE_REVISION", "Target revision changed");
  }
}

function requireDailyDocument(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new OperationError(400, "INVALID_INPUT", "content is required");
  }
  if (Buffer.byteLength(value, "utf8") > MAX_DAILY_DOCUMENT_BYTES) {
    throw new OperationError(413, "DOCUMENT_TOO_LARGE", "Daily document is too large");
  }
  return value;
}

function requireTaskLocator(value: unknown): DailyTaskLocator {
  if (!value || typeof value !== "object") {
    throw new OperationError(400, "INVALID_TASK", "Invalid task locator");
  }
  const task = value as Partial<DailyTaskLocator>;
  const validBase =
    typeof task.lineNumber === "number" &&
    Number.isInteger(task.lineNumber) &&
    task.lineNumber >= 0 &&
    typeof task.text === "string" &&
    typeof task.indent === "string" &&
    (typeof task.parentText === "string" || task.parentText === null);
  const validTaskId = task.taskId === undefined || task.taskId === null ||
    (typeof task.taskId === "string" && isValidTaskId(task.taskId));
  const validLevel = task.indentLevel === undefined ||
    (typeof task.indentLevel === "number" && Number.isInteger(task.indentLevel) && task.indentLevel >= 0);
  const validOccurrence = task.occurrence === undefined ||
    (typeof task.occurrence === "number" && Number.isInteger(task.occurrence) && task.occurrence >= 0);
  const validParentOccurrence = task.parentOccurrence === undefined || task.parentOccurrence === null ||
    (typeof task.parentOccurrence === "number" && Number.isInteger(task.parentOccurrence) && task.parentOccurrence >= 0);
  const validSiblingCount = task.siblingCount === undefined ||
    (typeof task.siblingCount === "number" && Number.isInteger(task.siblingCount) && task.siblingCount >= 0);
  const requiresSiblingCount = typeof task.occurrence === "number" && typeof task.siblingCount !== "number";
  if (!validBase || !validTaskId || !validLevel || !validOccurrence || !validParentOccurrence || !validSiblingCount || requiresSiblingCount) {
    throw new OperationError(400, "INVALID_TASK", "Invalid task locator");
  }
  return task as DailyTaskLocator;
}

function requireTaskText(value: unknown): string {
  const text = requireString(value, "text", MAX_TASK_TEXT_LENGTH);
  if (/[\r\n]/.test(text)) {
    throw new OperationError(400, "INVALID_TASK_TEXT", "Task text must be a single line");
  }
  if (hasTaskIdDefinitionMarker(text)) {
    throw new OperationError(400, "INVALID_TASK_TEXT", "Task text contains a reserved task id marker");
  }
  return text;
}

function validateTaskContent(content: string): DailyTask[] {
  const tasks = parseTasks(content);
  try {
    assertUniqueTaskIds(tasks);
  } catch (error) {
    if (error instanceof DuplicateTaskIdError) {
      throw new OperationError(409, "DUPLICATE_TASK_ID", "Daily journal contains duplicate task ids");
    }
    throw error;
  }
  const lines = content.split("\n");
  for (const task of tasks) {
    const line = lines[task.lineNumber] ?? "";
    if (!isValidTaskIdDefinition(line, task.taskId)) {
      throw new OperationError(409, "INVALID_TASK_ID", "Daily journal contains an invalid or repeated task id");
    }
  }
  return tasks;
}

function assignIdsToChangedTasks(
  oldContent: string,
  newContent: string,
  mapLine: (newLine: number) => number = (line) => line
): string {
  const oldLines = oldContent.split("\n");
  const newTasks = parseTasks(newContent);
  let content = newContent;
  for (const task of newTasks) {
    if (task.taskId) continue;
    const oldLine = oldLines[mapLine(task.lineNumber)];
    const currentLine = content.split("\n")[task.lineNumber];
    if (currentLine !== oldLine) {
      content = appendTaskIdAtLine(content, task.lineNumber, randomUUID());
    }
  }
  return content;
}

function taskLineTask(content: string, lineNumber: number): DailyTask | undefined {
  return parseTasks(content).find((task) => task.lineNumber === lineNumber);
}

function requireScheduleSection(content: string): { start: number; end: number } {
  const sections = dailySections(content);
  if (sections.schedule.status !== "ready" || !sections.schedule.range) {
    throw new OperationError(
      409,
      "DAILY_SECTION_INVALID",
      "Daily journal schedule section is missing or ambiguous",
    );
  }
  return sections.schedule.range;
}

function requireTaskInSchedule(content: string, task: DailyTask): void {
  const range = requireScheduleSection(content);
  if (task.lineNumber < range.start || task.lineNumber >= range.end) {
    throw new OperationError(409, "TASK_OUTSIDE_SCHEDULE", "Task is outside the daily schedule section");
  }
}

function requireSubtreeInSchedule(content: string, task: DailyTask): void {
  const range = requireScheduleSection(content);
  const tasks = parseTasks(content);
  const index = tasks.findIndex((candidate) => candidate.id === task.id);
  if (index < 0) return;
  const baseIndent = tasks[index].indentLevel;
  const subtreeEnd = (() => {
    let end = index + 1;
    while (end < tasks.length && tasks[end].indentLevel > baseIndent) end += 1;
    return end;
  })();
  for (let i = index; i < subtreeEnd; i += 1) {
    const line = tasks[i].lineNumber;
    if (line < range.start || line >= range.end) {
      throw new OperationError(409, "TASK_OUTSIDE_SCHEDULE", "Task subtree crosses the schedule section");
    }
  }
}

function requireScheduleForContentMutation(
  file: { text: string; oid: string } | null | undefined,
  request: OperationRequest,
): void {
  if (!file) return;
  requireRevisionForExisting(file, request);
  requireScheduleSection(file.text);
}

function completedLinkedIdeaIds(content: string): string[] {
  const ids = new Set<string>();
  for (const task of parseTasks(content)) {
    if (task.done && task.sourceIdeaId && isValidIdeaId(task.sourceIdeaId)) ids.add(task.sourceIdeaId);
  }
  return [...ids];
}

function requireIdeaTarget(request: OperationRequest): string {
  return requireIdeaId(request.targetId);
}

function validateSyncIdeaIds(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.ideaIds) || payload.ideaIds.length === 0 || payload.ideaIds.length > MAX_SYNC_IDEAS) {
    throw new OperationError(400, "INVALID_IDEA_IDS", "Invalid ideaIds");
  }
  return [...new Set(payload.ideaIds.map((value) => requireIdeaId(value)))];
}

export const OPERATION_DEFINITIONS: Partial<Record<OperationKind, OperationDefinition>> = {
  createDaily: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      if (request.baseRevision) throw new OperationError(400, "INVALID_BASE_REVISION", "createDaily must not send baseRevision");
      if (snapshot.files.has(path)) throw new OperationError(409, "DAILY_ALREADY_EXISTS", "Daily journal already exists");
      const template = snapshot.files.get(templatePath())?.text ?? null;
      const content = buildDailyTemplate(date, template);
      return {
        summary: `Create daily journal ${date}`,
        additions: [textAddition(path, content)],
        deletions: [],
        result: { path, content, sha: gitBlobOid(content), date },
      };
    },
  },
  addNote: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request, context) => {
      const date = requireDate(request.targetDate);
      const payload = payloadObject(request);
      const text = requireString(payload.content, "content", MAX_CONTENT_LENGTH);
      const daily = readDaily(snapshot, date);
      requireRevisionForExisting(daily.file ?? undefined, request);
      const time = getBeijingDateTimeString(context.now).slice(11, 16);
      const updated = insertIntoDailyNotesSection(daily.content, time, text);
      return {
        summary: `Add note to ${date}`,
        additions: [textAddition(daily.path, updated)],
        deletions: [],
        result: { path: daily.path, content: updated, sha: gitBlobOid(updated), time },
      };
    },
  },
  pushIdeaToDaily: {
    paths: (request) => [
      dailyPath(requireDate(request.targetDate)),
      templatePath(),
      inspirationPath(requireIdeaId(payloadObject(request).ideaId ?? request.targetId)),
    ],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const payload = payloadObject(request);
      const ideaId = requireIdeaId(payload.ideaId ?? request.targetId);
      const daily = readDaily(snapshot, date);
      requireScheduleForContentMutation(daily.file, request);
      validateTaskContent(daily.content);
      const ideaFile = snapshot.files.get(inspirationPath(ideaId));
      if (!ideaFile) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      const { body } = parseMarkdown(ideaFile.text);
      const title = extractTitle(body) || ideaId;
      const link = buildWikiLink(ideaId, title);
      validateTaskContent(daily.content);
      if (daily.content.includes(`[[${ideaId}|`) || daily.content.includes(`[[${ideaId}]]`)) {
        throw new OperationError(409, "DUPLICATE_IDEA", "Inspiration is already in daily journal");
      }
      const taskId = randomUUID();
      const updated = insertIntoDailySection(daily.content, `- [ ] ${link} ^if-${taskId}`);
      validateTaskContent(updated);
      return {
        summary: `Push idea ${ideaId} to ${date}`,
        additions: [textAddition(daily.path, updated)],
        deletions: [],
        result: { path: daily.path, content: updated, sha: gitBlobOid(updated), date, ideaId, taskId },
      };
    },
  },
  updateDaily: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    expandPaths: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const file = snapshot.files.get(dailyPath(date));
      if (!file) return [];
      const content = requireDailyDocument(payloadObject(request).content);
      const oldIds = new Set(completedLinkedIdeaIds(file.text));
      return completedLinkedIdeaIds(content)
        .filter((id) => !oldIds.has(id))
        .map((id) => inspirationPath(id));
    },
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) {
        throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      }
      const content = requireDailyDocument(payloadObject(request).content);
      validateTaskContent(content);
      const additions = content === file.text ? [] : [textAddition(path, content)];
      const oldIds = new Set(completedLinkedIdeaIds(file.text));
      const newIds = completedLinkedIdeaIds(content);
      const archivedIdeaIds: string[] = [];
      const missingIdeaIds: string[] = [];
      for (const ideaId of newIds) {
        if (oldIds.has(ideaId)) continue;
        const ideaPath = inspirationPath(ideaId);
        const ideaFile = snapshot.files.get(ideaPath);
        if (!ideaFile) {
          missingIdeaIds.push(ideaId);
          continue;
        }
        const { frontmatter } = parseMarkdown(ideaFile.text);
        if (String(frontmatter.status ?? "active") === "completed") continue;
        const updatedIdea = setFrontmatterField(ideaFile.text, "status", "completed");
        additions.push(textAddition(ideaPath, updatedIdea));
        archivedIdeaIds.push(ideaId);
      }
      return {
        summary: `Update daily journal ${date}`,
        additions,
        deletions: [],
        result: { path, content, sha: gitBlobOid(content), date, archivedIdeaIds, missingIdeaIds },
      };
    },
  },
  addTask: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const payload = payloadObject(request);
      const text = requireTaskText(payload.text);
      const priority = payload.priority ?? "p2";
      if (!isValidPriority(priority)) throw new OperationError(400, "INVALID_PRIORITY", "Invalid priority");
      const daily = readDaily(snapshot, date);
      requireScheduleForContentMutation(daily.file, request);
      validateTaskContent(daily.content);
      const taskId = randomUUID();
      const prioritySuffix = priority !== "p2" ? ` #${priority}` : "";
      const updated = insertIntoDailySection(daily.content, `- [ ] ${text}${prioritySuffix} ^if-${taskId}`);
      return {
        summary: `Add task to ${date}`,
        additions: [textAddition(daily.path, updated)],
        deletions: [],
        result: { path: daily.path, content: updated, sha: gitBlobOid(updated), date, taskId },
      };
    },
  },
  addSubtask: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      const parentLocator = requireTaskLocator(payload.parent);
      const text = requireTaskText(payload.text);
      const tasks = validateTaskContent(file.text);
      const located = locateTask(tasks, parentLocator);
      if (!located) throw new OperationError(409, "TASK_NOT_FOUND", "Parent task was not found");
      requireTaskInSchedule(file.text, located);
      let content = file.text;
      let parentTaskId = located.taskId;
      if (!parentTaskId) {
        parentTaskId = randomUUID();
        content = appendTaskIdAtLine(content, located.lineNumber, parentTaskId);
      }
      const parentTask = taskLineTask(content, located.lineNumber);
      if (!parentTask) throw new OperationError(409, "TASK_NOT_FOUND", "Parent task was not found");
      const childTaskId = randomUUID();
      const updated = insertSubtaskLine(content, parentTask, `${text} ^if-${childTaskId}`);
      return {
        summary: `Add subtask to ${date}`,
        additions: [textAddition(path, updated)],
        deletions: [],
        result: { path, content: updated, sha: gitBlobOid(updated), date, parentTaskId, taskId: childTaskId },
      };
    },
  },
  setTaskDone: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    expandPaths: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const file = snapshot.files.get(dailyPath(date));
      if (!file) return [];
      const ids = new Set<string>();
      for (const task of parseTasks(file.text)) {
        if (task.sourceIdeaId && isValidIdeaId(task.sourceIdeaId)) ids.add(task.sourceIdeaId);
      }
      return [...ids].map((id) => inspirationPath(id));
    },
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      const locator = requireTaskLocator(payload.task);
      if (typeof payload.done !== "boolean") throw new OperationError(400, "INVALID_TASK_DONE", "done must be a boolean");
      const tasks = validateTaskContent(file.text);
      const located = locateTask(tasks, locator);
      if (!located) throw new OperationError(409, "TASK_NOT_FOUND", "Task was not found");
      requireTaskInSchedule(file.text, located);
      requireSubtreeInSchedule(file.text, located);
      if (located.done === payload.done) {
        return {
          summary: `Set task done on ${date}`,
          additions: [],
          deletions: [],
          result: { path, content: file.text, sha: file.oid, date, taskId: located.taskId, archivedIdeaIds: [], missingIdeaIds: [] },
        };
      }
      const toggled = cascadeSetAtLine(file.text, located.lineNumber, payload.done);
      const updated = assignIdsToChangedTasks(file.text, toggled);
      const additions = [textAddition(path, updated)];
      const oldIds = new Set(completedLinkedIdeaIds(file.text));
      const newIds = completedLinkedIdeaIds(updated);
      const archivedIdeaIds: string[] = [];
      const missingIdeaIds: string[] = [];
      for (const ideaId of newIds) {
        if (oldIds.has(ideaId)) continue;
        const ideaPath = inspirationPath(ideaId);
        const ideaFile = snapshot.files.get(ideaPath);
        if (!ideaFile) { missingIdeaIds.push(ideaId); continue; }
        const { frontmatter } = parseMarkdown(ideaFile.text);
        if (String(frontmatter.status ?? "active") === "completed") continue;
        additions.push(textAddition(ideaPath, setFrontmatterField(ideaFile.text, "status", "completed")));
        archivedIdeaIds.push(ideaId);
      }
      const finalTask = taskLineTask(updated, located.lineNumber);
      return {
        summary: `Set task done on ${date}`,
        additions,
        deletions: [],
        result: {
          path,
          content: updated,
          sha: gitBlobOid(updated),
          date,
          taskId: finalTask?.taskId ?? located.taskId,
          archivedIdeaIds,
          missingIdeaIds,
        },
      };
    },
  },
  deleteTask: {
    paths: (request) => [dailyPath(requireDate(request.targetDate))],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      const task = requireTaskLocator(payload.task);
      const located = locateTask(validateTaskContent(file.text), task);
      if (!located) {
        return {
          summary: `Delete task from ${date}`,
          additions: [],
          deletions: [],
          result: { path, alreadyDeleted: true },
        };
      }
      requireTaskInSchedule(file.text, located);
      requireSubtreeInSchedule(file.text, located);
      const deleted = deleteTaskSubtreeAtLine(file.text, located.lineNumber);
      if (deleted === file.text) {
        return { summary: `Delete task from ${date}`, additions: [], deletions: [], result: { path, alreadyDeleted: true } };
      }
      const removedLines = file.text.split("\n").length - deleted.split("\n").length;
      const updated = assignIdsToChangedTasks(file.text, deleted, (line) =>
        line < located.lineNumber ? line : line + removedLines
      );
      return {
        summary: `Delete task from ${date}`,
        additions: [textAddition(path, updated)],
        deletions: [],
        result: { path, content: updated, sha: gitBlobOid(updated), date },
      };
    },
  },
  saveFocusSession: {
    paths: (request) => [dailyPath(requireDate(request.targetDate))],
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request) => {
      const date = requireDate(request.targetDate);
      const path = dailyPath(date);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "TARGET_NOT_FOUND", "Daily journal does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      const sessionId = requireString(payload.sessionId, "sessionId", 200);
      if (!Array.isArray(payload.sessions) || payload.sessions.length === 0 || payload.sessions.length > 100) {
        throw new OperationError(400, "INVALID_FOCUS_SESSION", "Invalid focus session");
      }
      const fileTasks = validateTaskContent(file.text);
      const allWrites = payload.sessions.map((value) => {
        if (!value || typeof value !== "object") throw new OperationError(400, "INVALID_FOCUS_SESSION", "Invalid focus target");
        const item = value as Record<string, unknown>;
        if (
          typeof item.baseDurationSeconds !== "number" ||
          !Number.isSafeInteger(item.baseDurationSeconds) ||
          item.baseDurationSeconds < 0 ||
          typeof item.additionalSeconds !== "number" ||
          !Number.isSafeInteger(item.additionalSeconds) ||
          item.additionalSeconds < 0
        ) {
          throw new OperationError(400, "INVALID_FOCUS_SESSION", "Invalid focus target");
        }
        return {
          task: requireTaskLocator(item.task),
          baseDurationSeconds: item.baseDurationSeconds,
          additionalSeconds: item.additionalSeconds,
        };
      });
      const writes = allWrites.filter((write) => write.additionalSeconds > 0);
      if (writes.length === 0) {
        return {
          summary: `Save focus session ${sessionId} on ${date}`,
          additions: [],
          deletions: [],
          result: { path, content: file.text, sha: file.oid, sessionId, date },
        };
      }
      for (const write of writes) {
        const located = locateTask(fileTasks, write.task);
        if (!located) {
          throw new OperationError(409, "TASK_NOT_FOUND", "Focus target task was not found");
        }
        requireTaskInSchedule(file.text, located);
      }
      let updated: string;
      try {
        updated = applyFocusSessionDurations(file.text, writes);
      } catch (error) {
        if (error instanceof FocusSessionApplyError) {
          throw new OperationError(error.code === "INVALID_DURATION" ? 400 : 409, error.code, error.message);
        }
        throw error;
      }
      updated = assignIdsToChangedTasks(file.text, updated);
      return {
        summary: `Save focus session ${sessionId} on ${date}`,
        additions: updated === file.text ? [] : [textAddition(path, updated)],
        deletions: [],
        result: { path, content: updated, sha: gitBlobOid(updated), sessionId, date },
      };
    },
  },
  createInspiration: {
    paths: (_request, context) => [inspirationPath(getBeijingTimestamp(context.now))],
    plan: (snapshot, request, context) => {
      const payload = payloadObject(request);
      const content = requireString(payload.content, "content", MAX_CONTENT_LENGTH);
      const priority = payload.priority ?? "p2";
      if (priority !== "p0" && priority !== "p1" && priority !== "p2" && priority !== "p3") {
        throw new OperationError(400, "INVALID_PRIORITY", "Invalid priority");
      }
      const tags = normalizeTags(payload.tags);
      const ideaId = getBeijingTimestamp(context.now);
      const path = inspirationPath(ideaId);
      if (snapshot.files.has(path)) {
        throw new OperationError(409, "ID_CONFLICT", "An inspiration with this timestamp id already exists");
      }
      const markdown = buildInspirationMarkdown({
        content,
        priority,
        tags,
        createdAt: getBeijingDateTimeString(context.now),
      });
      return {
        summary: `Create inspiration ${ideaId}`,
        additions: [textAddition(path, markdown)],
        deletions: [],
        result: { id: ideaId, path, sha: gitBlobOid(markdown), content, title: content, priority, tags },
      };
    },
  },
  appendInspirationPatch: {
    paths: (request) => [inspirationPath(requireIdeaTarget(request))],
    primaryPath: (request) => inspirationPath(requireIdeaTarget(request)),
    plan: (snapshot, request, context) => {
      const ideaId = requireIdeaTarget(request);
      const path = inspirationPath(ideaId);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const content = requireString(payloadObject(request).content, "content", MAX_PATCH_LENGTH);
      const timeStr = getBeijingDateTimeString(context.now).slice(0, 16);
      const updated = appendInspirationPatchLine(file.text, `- **${timeStr}** ${content}`);
      return {
        summary: `Append patch to ${ideaId}`,
        additions: [textAddition(path, updated)],
        deletions: [],
        result: { path, sha: gitBlobOid(updated), patch: { time: timeStr, content } },
      };
    },
  },
  setInspirationStatus: {
    paths: (request) => [inspirationPath(requireIdeaTarget(request))],
    primaryPath: (request) => inspirationPath(requireIdeaTarget(request)),
    plan: (snapshot, request) => {
      const ideaId = requireIdeaTarget(request);
      const path = inspirationPath(ideaId);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      const payload = payloadObject(request);
      if (!isValidStatus(payload.status)) throw new OperationError(400, "INVALID_STATUS", "Invalid status");
      const updated = setFrontmatterField(file.text, "status", payload.status);
      return {
        summary: `Set inspiration ${ideaId} status to ${payload.status}`,
        additions: updated === file.text ? [] : [textAddition(path, updated)],
        deletions: [],
        result: { path, sha: gitBlobOid(updated), status: payload.status, id: ideaId },
      };
    },
  },
  deleteInspiration: {
    paths: (request) => [inspirationPath(requireIdeaTarget(request))],
    primaryPath: (request) => inspirationPath(requireIdeaTarget(request)),
    plan: (snapshot, request) => {
      const ideaId = requireIdeaTarget(request);
      const path = inspirationPath(ideaId);
      const file = snapshot.files.get(path);
      if (!file) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      requireBaseRevision(request.baseRevision);
      if (request.baseRevision !== file.oid) throw new OperationError(409, "STALE_REVISION", "Target revision changed");
      return {
        summary: `Delete inspiration ${ideaId}`,
        additions: [],
        deletions: [{ path }],
        result: { path, id: ideaId, deleted: true },
      };
    },
  },
  syncIdeas: {
    paths: (request) => validateSyncIdeaIds(payloadObject(request)).map((id) => inspirationPath(id)),
    plan: (snapshot, request) => {
      const ids = validateSyncIdeaIds(payloadObject(request));
      const synced: string[] = [];
      const skipped: string[] = [];
      const missing: string[] = [];
      const additions = [];
      for (const ideaId of ids) {
        const path = inspirationPath(ideaId);
        const file = snapshot.files.get(path);
        if (!file) {
          missing.push(ideaId);
          continue;
        }
        const { frontmatter } = parseMarkdown(file.text);
        if (String(frontmatter.status ?? "active") === "completed") {
          skipped.push(ideaId);
          continue;
        }
        const updated = setFrontmatterField(file.text, "status", "completed");
        additions.push(textAddition(path, updated));
        synced.push(ideaId);
      }
      return {
        summary: `Sync ideas state (${synced.length})`,
        additions,
        deletions: [],
        result: { synced, skipped, missing, errors: [] },
      };
    },
  },
  attachImage: {
    paths: (request) => [dailyPath(requireDate(request.targetDate)), templatePath()],
    directories: (request) => {
      requireDate(request.targetDate);
      return [getAttachmentsDir()];
    },
    primaryPath: (request) => dailyPath(requireDate(request.targetDate)),
    plan: (snapshot, request, context) => {
      const date = requireDate(request.targetDate);
      const payload = payloadObject(request);
      if (typeof payload.time !== "string" || !/^\d{2}:\d{2}$/.test(payload.time)) {
        throw new OperationError(400, "INVALID_ANCHOR", "Invalid note time");
      }
      if (typeof payload.text !== "string" || payload.text.length === 0 || payload.text.length > 2000) {
        throw new OperationError(400, "INVALID_ANCHOR", "Invalid note text");
      }
      if (typeof payload.occurrence !== "number" || !Number.isInteger(payload.occurrence) || payload.occurrence < 0) {
        throw new OperationError(400, "INVALID_ANCHOR", "Invalid occurrence");
      }
      const base64 = assertBase64ImageSize(payload.imageBase64);
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) {
        throw new OperationError(413, "IMAGE_TOO_LARGE", "Image is too large");
      }
      const sniffed = sniffImageType(new Uint8Array(bytes));
      if (!sniffed) throw new OperationError(415, "UNSUPPORTED_IMAGE", "Unsupported image format");
      const ext = EXT_BY_TYPE[sniffed];
      const dir = getAttachmentsDir();
      const existingNames = new Set(snapshot.directories.get(dir) ?? []);
      let filename: string | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const suffix = attempt === 0 ? "" : `-${attempt + 1}`;
        const candidate = generateAttachmentFilename(ext, context.now, suffix);
        if (!existingNames.has(candidate)) {
          filename = candidate;
          break;
        }
      }
      if (!filename) throw new OperationError(409, "FILENAME_CONFLICT", "Attachment filename conflict");
      const daily = readDaily(snapshot, date);
      requireRevisionForExisting(daily.file ?? undefined, request);
      const updated = insertImageAfterDailyNote(
        daily.content,
        { time: payload.time, text: payload.text, occurrence: payload.occurrence },
        filename,
      );
      if (updated === null) throw new OperationError(404, "ANCHOR_NOT_FOUND", "Note anchor not found");
      const imagePath = attachmentPath(filename, dir);
      const imageBytesBase64 = bytes.toString("base64");
      return {
        summary: `Attach image ${filename} to ${date}`,
        additions: [
          textAddition(daily.path, updated),
          { path: imagePath, contentsBase64: imageBytesBase64 },
        ],
        deletions: [],
        result: {
          path: daily.path,
          content: updated,
          sha: gitBlobOid(updated),
          filename,
          imagePath,
          date,
        },
      };
    },
  },
};
