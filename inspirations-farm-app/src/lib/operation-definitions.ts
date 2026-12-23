import { getBeijingDateTimeString } from "./beijing-time";
import { deleteTaskSubtreeAtLine } from "./cascade";
import { applyFocusSessionDurations, FocusSessionApplyError } from "./focus-session";
import { gitBlobOid, type RepoSnapshot } from "./github-graphql";
import {
  extractTitle,
  insertIntoDailyNotesSection,
  insertIntoDailySection,
  locateTask,
  parseMarkdown,
  parseTasks,
  setFrontmatterField,
  type DailyTaskLocator,
} from "./markdown-utils";
import type { OperationDefinition, OperationKind, OperationRequest } from "./operation-engine";
import {
  MAX_CONTENT_LENGTH,
  MAX_DAILY_DOCUMENT_BYTES,
  OperationError,
  buildDailyTemplate,
  buildWikiLink,
  dailyPath,
  inspirationPath,
  isValidIdeaId,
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

function isDailyTaskLocator(value: unknown): value is DailyTaskLocator {
  if (!value || typeof value !== "object") return false;
  const task = value as Partial<DailyTaskLocator>;
  return (
    typeof task.lineNumber === "number" &&
    Number.isInteger(task.lineNumber) &&
    task.lineNumber >= 0 &&
    typeof task.text === "string" &&
    typeof task.indent === "string" &&
    (typeof task.parentText === "string" || task.parentText === null)
  );
}

function completedLinkedIdeaIds(content: string): string[] {
  const ids = new Set<string>();
  for (const task of parseTasks(content)) {
    if (task.done && task.sourceIdeaId && isValidIdeaId(task.sourceIdeaId)) ids.add(task.sourceIdeaId);
  }
  return [...ids];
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
      requireRevisionForExisting(daily.file ?? undefined, request);
      const ideaFile = snapshot.files.get(inspirationPath(ideaId));
      if (!ideaFile) throw new OperationError(404, "IDEA_NOT_FOUND", "Inspiration does not exist");
      const { body } = parseMarkdown(ideaFile.text);
      const title = extractTitle(body) || ideaId;
      const link = buildWikiLink(ideaId, title);
      if (daily.content.includes(`[[${ideaId}|`) || daily.content.includes(`[[${ideaId}]]`)) {
        throw new OperationError(409, "DUPLICATE_IDEA", "Inspiration is already in daily journal");
      }
      const updated = insertIntoDailySection(daily.content, `- [ ] ${link}`);
      return {
        summary: `Push idea ${ideaId} to ${date}`,
        additions: [textAddition(daily.path, updated)],
        deletions: [],
        result: { path: daily.path, content: updated, sha: gitBlobOid(updated), date, ideaId },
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
      if (!isDailyTaskLocator(payload.task)) throw new OperationError(400, "INVALID_TASK", "Invalid task locator");
      const task = payload.task as DailyTaskLocator;
      const located = locateTask(parseTasks(file.text), task);
      if (!located) {
        return {
          summary: `Delete task from ${date}`,
          additions: [],
          deletions: [],
          result: { path, alreadyDeleted: true },
        };
      }
      const updated = deleteTaskSubtreeAtLine(file.text, located.lineNumber);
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
      const writes = payload.sessions.map((value) => {
        if (!value || typeof value !== "object") throw new OperationError(400, "INVALID_FOCUS_SESSION", "Invalid focus target");
        const item = value as Record<string, unknown>;
        if (
          !isDailyTaskLocator(item.task) ||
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
          task: item.task,
          baseDurationSeconds: item.baseDurationSeconds,
          additionalSeconds: item.additionalSeconds,
        };
      });
      let updated: string;
      try {
        updated = applyFocusSessionDurations(file.text, writes);
      } catch (error) {
        if (error instanceof FocusSessionApplyError) {
          throw new OperationError(error.code === "INVALID_DURATION" ? 400 : 409, error.code, error.message);
        }
        throw error;
      }
      return {
        summary: `Save focus session ${sessionId} on ${date}`,
        additions: updated === file.text ? [] : [textAddition(path, updated)],
        deletions: [],
        result: { path, content: updated, sha: gitBlobOid(updated), sessionId, date },
      };
    },
  },
};
