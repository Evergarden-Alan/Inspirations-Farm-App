import { createHash } from "node:crypto";

import { OperationError } from "./write-contract";

export interface RepoIdentity {
  owner: string;
  repo: string;
  branch: string;
}

export interface SnapshotFile {
  path: string;
  oid: string;
  text: string;
}

export interface RepoSnapshot {
  headOid: string;
  headMessageBody?: string | null;
  headCommitUrl?: string | null;
  files: Map<string, SnapshotFile>;
  directories: Map<string, string[]>;
}

export interface CommitFileAddition {
  path: string;
  contentsBase64: string;
}

export interface CommitFileDeletion {
  path: string;
}

export interface CommitReceipt {
  commitOid: string;
  commitUrl: string;
}

export interface OperationCommit {
  commitOid: string;
  commitUrl: string;
  operationId: string;
  digest: string | null;
}

export interface GraphQLTransport {
  query<T>(query: string, variables: Record<string, unknown>): Promise<T>;
}

export class SnapshotMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotMismatchError";
  }
}

export class GitHeadConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHeadConflictError";
  }
}

export class GitTransportError extends Error {
  readonly status: number;

  constructor(message: string, status = 503) {
    super(message);
    this.name = "GitTransportError";
    this.status = status;
  }
}

export function gitBlobOid(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

export function getRepoIdentity(env: NodeJS.ProcessEnv = process.env): RepoIdentity {
  const owner = env.REPO_OWNER;
  const repo = env.REPO_NAME;
  const branch = env.REPO_BRANCH || "main";
  if (!owner || !repo) {
    throw new OperationError(503, "GITHUB_NOT_CONFIGURED", "GitHub repository is not configured");
  }
  return { owner, repo, branch };
}

export function createGraphQLTransport(env: NodeJS.ProcessEnv = process.env): GraphQLTransport {
  const token = env.GITHUB_PAT;
  const endpoint = env.GITHUB_GRAPHQL_URL || "https://api.github.com/graphql";
  if (!token) throw new OperationError(503, "GITHUB_NOT_CONFIGURED", "GitHub token is not configured");
  return {
    async query<T>(query: string, variables: Record<string, unknown>): Promise<T> {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          body: JSON.stringify({ query, variables }),
          cache: "no-store",
          signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        throw new GitTransportError(error instanceof Error ? error.message : "GitHub GraphQL unreachable");
      }
      let payload: { data?: T; errors?: Array<{ message?: string }> };
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        throw new GitTransportError(`GitHub GraphQL HTTP ${response.status} returned invalid JSON`, response.status);
      }
      if (!response.ok) {
        throw new GitTransportError(`GitHub GraphQL HTTP ${response.status}`, response.status);
      }
      const errors = payload.errors ?? [];
      if (errors.length > 0) {
        const message = errors.map((item) => item.message ?? "GraphQL error").join("; ");
        if (/expected branch to point to|expected.*oid|expectedHeadOid|not at expected|branch.*changed|head.*mismatch/i.test(message)) {
          throw new GitHeadConflictError(message);
        }
        if (/rate limit/i.test(message)) throw new GitTransportError(message, 429);
        throw new GitTransportError(message, 502);
      }
      if (!payload.data) throw new GitTransportError("GitHub GraphQL returned no data");
      return payload.data;
    },
  };
}

function qualifiedBranch(branch: string): string {
  return `refs/heads/${branch}`;
}

export async function readSnapshot(
  transport: GraphQLTransport,
  identity: RepoIdentity,
  options: { paths: string[]; directories?: string[] },
): Promise<RepoSnapshot> {
  const paths = [...new Set(options.paths)];
  const directories = [...new Set(options.directories ?? [])];
  const declarations = ["$owner: String!", "$repo: String!", "$branch: String!"];
  const variables: Record<string, unknown> = {
    owner: identity.owner,
    repo: identity.repo,
    branch: qualifiedBranch(identity.branch),
  };
  const fields: string[] = [];
  paths.forEach((path, index) => {
    declarations.push(`$expr${index}: String!`);
    variables[`expr${index}`] = `${identity.branch}:${path}`;
    fields.push(
      `p${index}: object(expression: $expr${index}) { ... on Blob { oid text isBinary } }`,
    );
  });
  directories.forEach((directory, index) => {
    declarations.push(`$dirExpr${index}: String!`);
    variables[`dirExpr${index}`] = `${identity.branch}:${directory}`;
    fields.push(
      `d${index}: object(expression: $dirExpr${index}) { ... on Tree { entries { name type } } }`,
    );
  });
  const query = `query Snapshot(${declarations.join(", ")}) {
    repository(owner: $owner, name: $repo) {
      ref(qualifiedName: $branch) { target { oid ... on Commit { messageBody url } } }
      ${fields.join("\n      ")}
    }
  }`;
  const data = await transport.query<{
    repository?: {
      ref?: { target?: { oid?: string; messageBody?: string | null; url?: string | null } } | null;
      [key: string]: unknown;
    } | null;
  }>(query, variables);
  const repository = data.repository;
  const headOid = repository?.ref?.target?.oid;
  if (!headOid) throw new OperationError(503, "BRANCH_NOT_FOUND", "Repository branch was not found");

  const files = new Map<string, SnapshotFile>();
  paths.forEach((path, index) => {
    const node = repository?.[`p${index}`] as { oid?: string; text?: string | null; isBinary?: boolean } | null | undefined;
    if (!node) return;
    if (!node.oid || typeof node.text !== "string" || node.isBinary) {
      throw new OperationError(422, "NON_TEXT_FILE", `File is not text: ${path}`);
    }
    if (gitBlobOid(node.text) !== node.oid) {
      throw new SnapshotMismatchError(`Snapshot content does not match blob OID for ${path}`);
    }
    files.set(path, { path, oid: node.oid, text: node.text });
  });

  const directoryEntries = new Map<string, string[]>();
  directories.forEach((directory, index) => {
    const node = repository?.[`d${index}`] as { entries?: Array<{ name?: string; type?: string }> } | null | undefined;
    directoryEntries.set(
      directory,
      (node?.entries ?? []).map((entry) => entry.name ?? "").filter((name) => name.length > 0),
    );
  });

  return {
    headOid,
    headMessageBody: repository?.ref?.target?.messageBody ?? null,
    headCommitUrl: repository?.ref?.target?.url ?? null,
    files,
    directories: directoryEntries,
  };
}

export async function createCommit(
  transport: GraphQLTransport,
  identity: RepoIdentity,
  input: {
    expectedHeadOid: string;
    operationId: string;
    summary: string;
    digest: string;
    additions: CommitFileAddition[];
    deletions: CommitFileDeletion[];
  },
): Promise<CommitReceipt> {
  const mutation = `mutation Commit($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) {
      commit { oid url }
    }
  }`;
  const data = await transport.query<{
    createCommitOnBranch?: { commit?: { oid?: string; url?: string } };
  }>(mutation, {
    input: {
      branch: { repositoryNameWithOwner: `${identity.owner}/${identity.repo}`, branchName: identity.branch },
      expectedHeadOid: input.expectedHeadOid,
      clientMutationId: input.operationId,
      message: {
        headline: input.summary,
        body: `Inspirations-Farm-Operation: ${input.operationId}\nInspirations-Farm-Digest: ${input.digest}`,
      },
      fileChanges: {
        additions: input.additions.map((addition) => ({
          path: addition.path,
          contents: addition.contentsBase64,
        })),
        deletions: input.deletions.map((deletion) => ({ path: deletion.path })),
      },
    },
  });
  const commit = data.createCommitOnBranch?.commit;
  if (!commit?.oid) throw new GitTransportError("GraphQL returned no commit OID");
  return { commitOid: commit.oid, commitUrl: commit.url ?? "" };
}


export function parseOperationMessage(messageBody: string | null | undefined): { operationId: string; digest: string | null } | null {
  if (!messageBody) return null;
  const lines = messageBody.split("\n").map((line) => line.trim());
  const operationLine = lines.find((line) => line.startsWith("Inspirations-Farm-Operation:"));
  if (!operationLine) return null;
  const operationId = operationLine.slice("Inspirations-Farm-Operation:".length).trim();
  if (!operationId) return null;
  const digestLine = lines.find((line) => line.startsWith("Inspirations-Farm-Digest:"));
  const digest = digestLine ? digestLine.slice("Inspirations-Farm-Digest:".length).trim() : null;
  return { operationId, digest };
}

export async function findOperationCommit(
  transport: GraphQLTransport,
  identity: RepoIdentity,
  operationId: string,
): Promise<OperationCommit | null> {
  const query = `query RecentCommits($owner: String!, $repo: String!, $branch: String!) {
    repository(owner: $owner, name: $repo) {
      ref(qualifiedName: $branch) {
        target {
          ... on Commit {
            history(first: 50) {
              nodes { oid url messageBody }
            }
          }
        }
      }
    }
  }`;
  const data = await transport.query<{
    repository?: {
      ref?: {
        target?: {
          history?: { nodes?: Array<{ oid?: string; url?: string; messageBody?: string }> };
        };
      } | null;
    } | null;
  }>(query, {
    owner: identity.owner,
    repo: identity.repo,
    branch: qualifiedBranch(identity.branch),
  });
  const nodes = data.repository?.ref?.target?.history?.nodes ?? [];
  for (const node of nodes) {
    if (!node.oid || typeof node.messageBody !== "string") continue;
    const parsed = parseOperationMessage(node.messageBody);
    if (!parsed || parsed.operationId !== operationId) continue;
    return { commitOid: node.oid, commitUrl: node.url ?? "", operationId, digest: parsed.digest };
  }
  return null;
}
