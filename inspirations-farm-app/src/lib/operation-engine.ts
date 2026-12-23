import { canonicalDigest, isValidOperationId, OperationError } from "./write-contract";
import {
  GitHeadConflictError,
  GitTransportError,
  SnapshotMismatchError,
  createCommit,
  createGraphQLTransport,
  findOperationCommit,
  getRepoIdentity,
  parseOperationMessage,
  readSnapshot,
  type CommitFileAddition,
  type CommitFileDeletion,
  type GraphQLTransport,
  type RepoIdentity,
  type RepoSnapshot,
} from "./github-graphql";

export type OperationKind =
  | "createDaily"
  | "addNote"
  | "attachImage"
  | "pushIdeaToDaily"
  | "updateDaily"
  | "addTask"
  | "addSubtask"
  | "setTaskDone"
  | "deleteTask"
  | "saveFocusSession"
  | "createInspiration"
  | "appendInspirationPatch"
  | "setInspirationStatus"
  | "deleteInspiration"
  | "syncIdeas";

export interface OperationRequest {
  operationId: string;
  kind: OperationKind;
  targetDate?: string | null;
  targetId?: string | null;
  baseRevision?: string | null;
  payload: unknown;
}

export interface OperationPlan {
  summary: string;
  additions: CommitFileAddition[];
  deletions: CommitFileDeletion[];
  result: Record<string, unknown>;
}

export interface OperationDefinition {
  paths(request: OperationRequest, context: { now: Date }): string[];
  directories?(request: OperationRequest, context: { now: Date }): string[];
  primaryPath?(request: OperationRequest, context: { now: Date }): string | null;
  expandPaths?(snapshot: RepoSnapshot, request: OperationRequest, context: { now: Date }): string[];
  plan(snapshot: RepoSnapshot, request: OperationRequest, context: { now: Date; digest: string }): Promise<OperationPlan> | OperationPlan;
}

export interface CommittedResult {
  ok: true;
  state: "committed" | "noop" | "duplicate";
  operationId: string;
  revision: string;
  commitOid?: string;
  commitUrl?: string;
  result: Record<string, unknown>;
}

export interface PendingResult {
  ok: false;
  state: "pending_verification";
  operationId: string;
}

export type OperationResult = CommittedResult | PendingResult;

export interface OperationStatus {
  state: "committed" | "pending_verification";
  operationId: string;
  revision: string | null;
  commitOid?: string;
  commitUrl?: string;
}

export interface OperationDeps {
  transport?: GraphQLTransport;
  identity?: RepoIdentity;
  definitions?: Partial<Record<OperationKind, OperationDefinition>>;
  now?: Date;
}

function duplicateResult(existing: { commitOid: string; commitUrl: string }, operationId: string): CommittedResult {
  return {
    ok: true,
    state: "duplicate",
    operationId,
    revision: existing.commitOid,
    commitOid: existing.commitOid,
    commitUrl: existing.commitUrl,
    result: {},
  };
}

function mapTransportError(error: unknown): OperationError {
  if (error instanceof OperationError) return error;
  if (error instanceof GitTransportError) {
    const status = error.status === 429 ? 429 : 503;
    return new OperationError(status, status === 429 ? "RATE_LIMITED" : "GITHUB_UNAVAILABLE", error.message);
  }
  if (error instanceof Error) return new OperationError(503, "GITHUB_UNAVAILABLE", error.message);
  return new OperationError(500, "INTERNAL_ERROR", "Unexpected operation error");
}

export async function executeOperation(
  request: OperationRequest,
  deps: OperationDeps = {},
): Promise<OperationResult> {
  const transport = deps.transport ?? createGraphQLTransport();
  const identity = deps.identity ?? getRepoIdentity();
  const definitions: Partial<Record<OperationKind, OperationDefinition>> =
    deps.definitions ??
    ((await import("./operation-definitions" as string)) as {
      OPERATION_DEFINITIONS: Partial<Record<OperationKind, OperationDefinition>>;
    }).OPERATION_DEFINITIONS;
  const now = deps.now ?? new Date();
  if (!isValidOperationId(request.operationId)) {
    throw new OperationError(400, "INVALID_OPERATION_ID", "Invalid operationId");
  }
  const definition = definitions[request.kind];
  if (!definition) throw new OperationError(400, "UNKNOWN_KIND", "Unknown operation kind");
  if (request.targetDate !== undefined && request.targetDate !== null && typeof request.targetDate !== "string") {
    throw new OperationError(400, "INVALID_TARGET_DATE", "Invalid targetDate");
  }
  if (request.targetId !== undefined && request.targetId !== null && typeof request.targetId !== "string") {
    throw new OperationError(400, "INVALID_TARGET_ID", "Invalid targetId");
  }
  if (request.baseRevision !== undefined && request.baseRevision !== null && typeof request.baseRevision !== "string") {
    throw new OperationError(400, "INVALID_BASE_REVISION", "Invalid baseRevision");
  }
  const digest = canonicalDigest(request);

  let existing;
  try {
    existing = await findOperationCommit(transport, identity, request.operationId);
  } catch (error) {
    throw mapTransportError(error);
  }
  if (existing) {
    if (existing.digest === digest) return duplicateResult(existing, request.operationId);
    throw new OperationError(409, "OPERATION_ID_CONFLICT", "operationId already used with different content");
  }

  let lastHeadConflict: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const context = { now };
      let paths = definition.paths(request, context);
      const directories = definition.directories?.(request, context) ?? [];
      let snapshot = await readSnapshot(transport, identity, { paths, directories });
      const expanded = definition.expandPaths?.(snapshot, request, context) ?? [];
      const additional = expanded.filter((path) => !paths.includes(path));
      if (additional.length > 0) {
        paths = [...paths, ...additional];
        snapshot = await readSnapshot(transport, identity, { paths, directories });
      }
      const headOperation = parseOperationMessage(snapshot.headMessageBody);
      if (headOperation && headOperation.operationId === request.operationId) {
        if (headOperation.digest === digest) {
          return duplicateResult(
            { commitOid: snapshot.headOid, commitUrl: snapshot.headCommitUrl ?? "" },
            request.operationId,
          );
        }
        throw new OperationError(409, "OPERATION_ID_CONFLICT", "operationId already used with different content");
      }
      const primaryPath = definition.primaryPath?.(request, context) ?? null;
      if (request.baseRevision && primaryPath) {
        const target = snapshot.files.get(primaryPath);
        if (!target) throw new OperationError(404, "TARGET_NOT_FOUND", "Target file does not exist");
        if (target.oid !== request.baseRevision) {
          throw new OperationError(409, "STALE_REVISION", "Target revision changed");
        }
      }
      const plan = await definition.plan(snapshot, request, { ...context, digest });
      if (plan.additions.length === 0 && plan.deletions.length === 0) {
        return {
          ok: true,
          state: "noop",
          operationId: request.operationId,
          revision: snapshot.headOid,
          result: plan.result,
        };
      }
      const additionPaths = new Set(plan.additions.map((item) => item.path));
      for (const deletion of plan.deletions) {
        if (additionPaths.has(deletion.path)) {
          throw new OperationError(500, "PLAN_CONFLICT", "Operation cannot add and delete the same path");
        }
      }
      let receipt;
      try {
        receipt = await createCommit(transport, identity, {
          expectedHeadOid: snapshot.headOid,
          operationId: request.operationId,
          summary: plan.summary,
          digest,
          additions: plan.additions,
          deletions: plan.deletions,
        });
      } catch (commitError) {
        if (commitError instanceof GitHeadConflictError) {
          lastHeadConflict = commitError;
          continue;
        }
        if (commitError instanceof SnapshotMismatchError) continue;
        let confirmed;
        try {
          confirmed = await findOperationCommit(transport, identity, request.operationId);
        } catch {
          return { ok: false, state: "pending_verification", operationId: request.operationId };
        }
        if (confirmed) {
          if (confirmed.digest === digest) return duplicateResult(confirmed, request.operationId);
          throw new OperationError(409, "OPERATION_ID_CONFLICT", "operationId already used with different content");
        }
        return { ok: false, state: "pending_verification", operationId: request.operationId };
      }
      return {
        ok: true,
        state: "committed",
        operationId: request.operationId,
        revision: receipt.commitOid,
        commitOid: receipt.commitOid,
        commitUrl: receipt.commitUrl,
        result: plan.result,
      };
    } catch (error) {
      if (error instanceof SnapshotMismatchError) continue;
      if (error instanceof GitHeadConflictError) {
        lastHeadConflict = error;
        continue;
      }
      throw mapTransportError(error);
    }
  }
  if (lastHeadConflict) {
    throw new OperationError(409, "HEAD_CONFLICT", "Repository changed concurrently after three attempts");
  }
  throw new OperationError(409, "HEAD_CONFLICT", "Repository changed concurrently");
}

export async function getOperationStatus(
  operationId: string,
  deps: Pick<OperationDeps, "transport" | "identity"> = {},
): Promise<OperationStatus> {
  if (!isValidOperationId(operationId)) {
    throw new OperationError(400, "INVALID_OPERATION_ID", "Invalid operationId");
  }
  const transport = deps.transport ?? createGraphQLTransport();
  const identity = deps.identity ?? getRepoIdentity();
  let existing;
  try {
    existing = await findOperationCommit(transport, identity, operationId);
  } catch (error) {
    throw mapTransportError(error);
  }
  if (!existing) {
    return { state: "pending_verification", operationId, revision: null };
  }
  return {
    state: "committed",
    operationId,
    revision: existing.commitOid,
    commitOid: existing.commitOid,
    commitUrl: existing.commitUrl,
  };
}
