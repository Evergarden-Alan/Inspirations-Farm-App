import { randomUUID } from "node:crypto";

const EXPECTED_REPO = "inspirations-farm-test-vault";
const INSPIRATION_PATH = "Inspirations/2026-01-01-000000.md";

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required test variable: ${name}`);
  return value;
}

async function graphql(query, variables, token) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ query, variables }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`GitHub GraphQL HTTP ${response.status}`);
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((error) => error.message).join("; "));
  }
  return payload.data;
}

const inspiration = `---
type: inspiration
status: active
create: 2026-01-01 00:00:00
priority: p2
tags: [e2e]
---
# Render fixture

Inline math: $E = mc^2$

$$
\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}
$$

~~~mermaid
graph TD
  A[Start] --> B[Rendered]
~~~

<img src=x onerror="window.__fixtureXss=1">
`;

const template = `---
tags:
  - diary
date: {{date}}
---
# 当日日程

# 本日总结

## 今日杂记
`;

async function main() {
  if (process.env.RUN_GITHUB_INTEGRATION !== "1") {
    throw new Error("Refusing GitHub integration without RUN_GITHUB_INTEGRATION=1");
  }

  const owner = requiredEnv("TEST_REPO_OWNER");
  const repo = requiredEnv("TEST_REPO_NAME");
  if (repo !== EXPECTED_REPO) {
    throw new Error(`Refusing repository ${repo}; expected ${EXPECTED_REPO}`);
  }

  const token = requiredEnv("TEST_GITHUB_PAT");
  const branch = process.env.TEST_BRANCH || "refs/heads/main";
  const branchName = branch.replace(/^refs\/heads\//, "");

  const headData = await graphql(
    `query TestHead($owner: String!, $repo: String!, $branch: String!) {
      repository(owner: $owner, name: $repo) {
        ref(qualifiedName: $branch) { target { oid } }
      }
    }`,
    { owner, repo, branch },
    token,
  );
  const expectedHeadOid = headData.repository?.ref?.target?.oid;
  if (!expectedHeadOid) throw new Error(`Test branch not found: ${branch}`);

  const additions = [
    { path: INSPIRATION_PATH, text: inspiration },
    { path: "Templates/Diary_Template.md", text: template },
    { path: "Journal/Daily/.gitkeep", text: "" },
    { path: "Assets/Sources/.gitkeep", text: "" },
  ].map(({ path, text }) => ({
    path,
    contents: Buffer.from(text, "utf8").toString("base64"),
  }));

  const operationId = randomUUID();
  const committed = await graphql(
    `mutation SmokeCommit($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) {
        commit { oid url }
      }
    }`,
    {
      input: {
        branch: {
          repositoryNameWithOwner: `${owner}/${repo}`,
          branchName,
        },
        expectedHeadOid,
        clientMutationId: operationId,
        message: {
          headline: "test: seed isolated render fixtures",
          body: `Inspirations-Farm-Operation: ${operationId}`,
        },
        fileChanges: { additions, deletions: [] },
      },
    },
    token,
  );

  const commit = committed.createCommitOnBranch?.commit;
  if (!commit?.oid) throw new Error("GraphQL returned no commit OID");

  const verified = await graphql(
    `query VerifyFixture($owner: String!, $repo: String!, $expression: String!) {
      repository(owner: $owner, name: $repo) {
        object(expression: $expression) {
          ... on Blob { oid text }
        }
      }
    }`,
    { owner, repo, expression: `${branchName}:${INSPIRATION_PATH}` },
    token,
  );
  if (!verified.repository?.object?.text?.includes("# Render fixture")) {
    throw new Error("Committed render fixture could not be read back");
  }

  console.log(JSON.stringify({
    ok: true,
    operationId,
    commitOid: commit.oid,
    commitUrl: commit.url,
    files: additions.map((file) => file.path),
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
