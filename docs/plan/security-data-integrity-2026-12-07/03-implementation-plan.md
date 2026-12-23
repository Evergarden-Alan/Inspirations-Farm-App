# Security and Data Integrity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish an isolated, executable foundation for the approved security and data-integrity work: GraphQL commit capability, regression fixtures, supported dependency versions, browser rendering checks, and evidence-based execution records.

**Architecture:** This document is the five-phase master plan plus the complete Phase 0 plan. Phase 0 changes test/tooling and dependency baselines only; it does not implement authentication or the production write layer. Phases 1–4 each require a separate detailed plan and review before execution.

**Tech Stack:** Node.js >=22.12.0, Next.js 16.5.0, React 19.2.4, TypeScript, Node test runner, GitHub GraphQL `createCommitOnBranch`, Playwright 1.65.2, Mermaid 12.4.1, DOMPurify 3.5.1, KaTeX 0.19.1

**Spec:** `docs/plan/security-data-integrity-2026-12-07/02-design.md`

## Global Constraints

- No read or write test against the real vault; only the private repository named `inspirations-farm-test-vault` may receive integration writes.
- Never print `.env.local`, PATs, session secrets or private note contents. Integration scripts read only `TEST_*` variables.
- `RUN_GITHUB_INTEGRATION=1` and the exact test repository name are mandatory for network integration tests.
- Mermaid 12.4.1 requires Node.js >=22.12.0. Local Node.js is v26.13.1; deployment must also be verified before release.
- Read `inspirations-farm-app/node_modules/next/dist/docs/01-app/01-getting-started/18-upgrading.md` and `.../01-app/02-guides/upgrading/version-16.md` before changing Next.js.
- Follow TDD for new behavior and characterization tests for dependency upgrades. Record passed / failed / not-run in `04-verification.md`.
- Do not implement Phase 1–4 production behavior from this document; each phase needs its own approved `phase-N-implementation-plan.md`.
- Do not deploy Phase 0–2 independently. The first production candidate must complete Phase 3.
- Before execution, obtain explicit user approval to create branch `fix/security-data-integrity`. Do not create a worktree unless the user explicitly requests one.
- Commit steps are conditional: run them only when the user explicitly asks for a commit at that task. Otherwise show the exact diff and record the task as uncommitted.
- No automatic push, PR, cloud-resource creation, Vercel configuration change or production deployment.

## Review Focus

1. **Wrong repository or missing integration opt-in:** expected behavior is a failure before any network request. Covered by Task 1, Steps 3 and 5.
2. **Missing test branch/HEAD:** expected behavior is a failure before `createCommitOnBranch`, not a commit to a fallback branch. Covered by Task 1, Step 6.
3. **Node.js below 22.12.0:** expected behavior is an explicit compatibility failure before Mermaid 12 is accepted. Covered by Task 3, Steps 1 and 4, and Task 5, Step 2.
4. **Next.js upgrade changes dynamic rendering:** `/`, `/inspirations`, `/jottings`, and all three API routes must remain `ƒ` dynamic in build output. Covered by Task 3, Step 6.
5. **Rendering upgrade executes raw HTML or breaks Mermaid/KaTeX:** raw fixture HTML must not create an `onerror` image or set `window.__fixtureXss`; Mermaid SVG and `.katex` must render. Covered by Task 4, Steps 3 and 6.

---

## Master Phase Map

| Phase | Deliverable and owning spec sections | Required detailed plan and gate |
|---|---|---|
| 0 | Isolated test vault, GraphQL capability gate, fixtures, dependency baseline, browser rendering regression, execution records (§15–17) | This document. All tasks pass before Phase 1 planning. |
| 1 | Server sessions, persistent IP/global throttling, per-loader/API auth, public login, read-only GET, static-only SW cache (§5–6) | `phase-1-implementation-plan.md`. Unauthenticated requests produce no private payload and no GitHub calls. |
| 2 | Unified GraphQL atomic writes, snapshot validation, operation IDs, business APIs, resource validation, structured YAML, retry policy (§7–9) | `phase-2-implementation-plan.md`. Real test-vault multi-file and conflict tests pass. |
| 3 | Persistent task IDs, manual logical-day switch, focus migration, Markdown fixes, request sequencing, archive-first deletion (§10–13) | `phase-3-implementation-plan.md`. Every P0/P1 reproduction and browser workflow passes. |
| 4 | Bounded reads, per-file error isolation, CI, documentation and final independent test-vault E2E (§14–18) | `phase-4-implementation-plan.md`. Full release checklist and applicability-reviewed dependency audit pass. |

---

### Task 1: Isolated GraphQL Capability Gate

**Files:**
- Create: `inspirations-farm-app/tests/github-graphql-smoke.mjs`
- Modify: `inspirations-farm-app/package.json`
- Modify: `inspirations-farm-app/.env.example`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`

**Interfaces:**
- Consumes: `TEST_GITHUB_PAT`, `TEST_REPO_OWNER`, `TEST_REPO_NAME`, `TEST_BRANCH`, `RUN_GITHUB_INTEGRATION`.
- Produces: executable `npm run test:github`; seeds the isolated vault with one Mermaid/KaTeX/raw-HTML inspiration, a diary template, and required directories. Task 4 consumes those fixtures.

- [ ] **Step 1: Create the execution branch only after explicit user approval**

```bash
git switch -c fix/security-data-integrity
```

Expected: branch `fix/security-data-integrity` is created from `main@0cbfec4`. If the user has not explicitly approved branch creation and task execution, stop here.

- [ ] **Step 2: Obtain the isolated repository and limited credential through the user**

The user must provide through the environment, not chat:

- A private GitHub repository named exactly `inspirations-farm-test-vault`, initialized with a README on `main`.
- A fine-grained PAT restricted to that repository with Contents read/write.
- `TEST_REPO_OWNER` set to the repository owner.

Do not create the repository or PAT through tools unless the user separately authorizes those outward-facing actions. Do not read the existing production `GITHUB_PAT`.

- [ ] **Step 3: Write the integration harness and verify the opt-in guard fails**

Create `tests/github-graphql-smoke.mjs`:

```js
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
```

Run:

```bash
node inspirations-farm-app/tests/github-graphql-smoke.mjs
```

Expected: FAIL with `Refusing GitHub integration without RUN_GITHUB_INTEGRATION=1` before any network call.

- [ ] **Step 4: Register the script and document test-only variable names**

Add to `package.json` scripts without changing existing scripts:

```json
"test:github": "node tests/github-graphql-smoke.mjs"
```

Append to `.env.example`:

```dotenv
# Isolated integration test only — never use the real vault or production PAT
TEST_GITHUB_PAT=
TEST_REPO_OWNER=
TEST_REPO_NAME=inspirations-farm-test-vault
TEST_BRANCH=refs/heads/main
RUN_GITHUB_INTEGRATION=0
```

- [ ] **Step 5: Verify a wrong repository name is rejected before network access**

```bash
RUN_GITHUB_INTEGRATION=1 \
TEST_REPO_OWNER=example-owner \
TEST_REPO_NAME=not-the-test-vault \
TEST_GITHUB_PAT=dummy-not-a-real-token \
npm --prefix inspirations-farm-app run test:github
```

Expected: FAIL with `Refusing repository not-the-test-vault; expected inspirations-farm-test-vault`. No GitHub request is made.

- [ ] **Step 6: Verify a missing branch fails before mutation**

Using the real test-only variables supplied by the user:

```bash
RUN_GITHUB_INTEGRATION=1 \
TEST_REPO_OWNER="$TEST_REPO_OWNER" \
TEST_REPO_NAME=inspirations-farm-test-vault \
TEST_GITHUB_PAT="$TEST_GITHUB_PAT" \
TEST_BRANCH=refs/heads/not-a-branch \
npm --prefix inspirations-farm-app run test:github
```

Expected: FAIL with `Test branch not found: refs/heads/not-a-branch`. The mutation is not called.

- [ ] **Step 7: Run the real isolated capability test**

```bash
RUN_GITHUB_INTEGRATION=1 \
TEST_REPO_OWNER="$TEST_REPO_OWNER" \
TEST_REPO_NAME=inspirations-farm-test-vault \
TEST_GITHUB_PAT="$TEST_GITHUB_PAT" \
TEST_BRANCH=refs/heads/main \
npm --prefix inspirations-farm-app run test:github
```

Expected: PASS with `ok: true`, a new commit OID, and all four seeded paths. If GraphQL permission fails, stop the phase and return the implementation choice to the user; do not broaden the PAT.

- [ ] **Step 8: Record evidence and optionally commit**

Append actual command outcomes and the test commit OID/URL (not the PAT) to `04-verification.md`.

Only with explicit user approval:

```bash
git add inspirations-farm-app/tests/github-graphql-smoke.mjs inspirations-farm-app/package.json inspirations-farm-app/.env.example docs/plan/security-data-integrity-2026-12-07/04-verification.md
git commit -m "test: verify isolated GraphQL commit capability" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 2: Security Fixtures and Persistent Execution Records

**Files:**
- Create: `inspirations-farm-app/tests/fixtures/security/mixed-indent.md`
- Create: `inspirations-farm-app/tests/fixtures/security/fenced-task.md`
- Create: `inspirations-farm-app/tests/fixtures/security/malformed-tags.json`
- Create: `inspirations-farm-app/tests/fixtures/security/invalid-dates.json`
- Create: `inspirations-farm-app/tests/security-fixtures.test.mjs`
- Create: `inspirations-farm-app/progress.txt`
- Create: `inspirations-farm-app/lessons.md`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`

**Interfaces:**
- Consumes: no production or real-vault data.
- Produces: exact adversarial fixtures consumed by later Markdown/date phases; `progress.txt` and `lessons.md` required by the Vibe Coding resume workflow.

- [ ] **Step 1: Write the failing fixture contract test**

Create `tests/security-fixtures.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fixture = (name) => readFileSync(
  new URL(`./fixtures/security/${name}`, import.meta.url),
  "utf8",
);

test("mixed-indent fixture preserves tab and two-space sibling shapes", () => {
  const text = fixture("mixed-indent.md");
  assert.ok(text.includes("\n\t- [ ] parent\n  - [ ] sibling"));
});

test("fenced-task fixture has an unindented code line inside the indented fence", () => {
  const text = fixture("fenced-task.md");
  assert.ok(text.includes("\n  ```\ncode\n  ```"));
});

test("adversarial fixtures retain the exact YAML and calendar inputs", () => {
  const tags = JSON.parse(fixture("malformed-tags.json"));
  const dates = JSON.parse(fixture("invalid-dates.json"));
  assert.equal(tags[0], "[");
  assert.equal(tags[1], "safe]\nextraField: injected\n#");
  assert.ok(dates.includes("2026-02-30"));
  assert.ok(dates.includes("2026-13-01"));
});
```

Run:

```bash
cd inspirations-farm-app && node --test tests/security-fixtures.test.mjs
```

Expected: FAIL because the fixture files do not exist.

- [ ] **Step 2: Add the exact fixtures**

`tests/fixtures/security/mixed-indent.md`:

```md
- [ ] root
	- [ ] parent
  - [ ] sibling
```

`tests/fixtures/security/fenced-task.md`:

~~~~md
- [ ] parent
  ```
code
  ```
- [ ] sibling
~~~~

`tests/fixtures/security/malformed-tags.json`:

```json
["[", "safe]\nextraField: injected\n#"]
```

`tests/fixtures/security/invalid-dates.json`:

```json
["2026-02-30", "2026-13-01"]
```

- [ ] **Step 3: Run the fixture test and the full suite**

```bash
npm --prefix inspirations-farm-app test
```

Expected: PASS, including all three fixture contracts and the existing 56 tests.

- [ ] **Step 4: Initialize execution records**

Create `progress.txt`:

```text
Done
- Review, design, GraphQL capability gate and adversarial fixture contracts

Doing
- Phase 0 dependency and rendering baseline

Next
- Upgrade Next.js and rendering dependencies
- Complete Phase 0 audit, then write phase-1-implementation-plan.md

Bugs
- All findings in 01-review.md remain open unless a later verification entry proves otherwise
```

Create `lessons.md`:

```md
# Lessons

## Existing green tests do not cover API or SSR safety
- Symptom: 56 tests, typecheck, lint and build pass while privacy and wrong-write reproductions fail.
- Cause: previous coverage concentrated on pure happy-path utilities.
- Prevention: every reviewed bug starts with an exact fixture and an owning regression test.

## Network replay is not universally safe
- Symptom: create/append operations can be duplicated after a lost response.
- Cause: the same retry default was applied to every HTTP method.
- Prevention: mutations must declare idempotency before automatic retry is enabled.

## Do not use real-vault writes for verification
- Symptom: local .env points at the same vault used by production.
- Cause: development and production persistence were shared.
- Prevention: integration scripts accept only TEST_* variables and the exact isolated repository name.
```

- [ ] **Step 5: Record and optionally commit**

Update `04-verification.md` with the actual new test count and outcomes. Only with explicit user approval:

```bash
git add inspirations-farm-app/tests/fixtures/security inspirations-farm-app/tests/security-fixtures.test.mjs inspirations-farm-app/progress.txt inspirations-farm-app/lessons.md docs/plan/security-data-integrity-2026-12-07/04-verification.md
git commit -m "test: add security regression fixtures" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 3: Next.js 16.5.0 Baseline Upgrade

**Files:**
- Modify: `inspirations-farm-app/package.json`
- Modify: `inspirations-farm-app/package-lock.json`
- Modify: `inspirations-farm-app/progress.txt`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`

**Interfaces:**
- Consumes: Node.js >=22.12.0 and the existing green suite.
- Produces: Next.js and `eslint-config-next` locked to 16.5.0 with dynamic route output unchanged.

- [ ] **Step 1: Verify runtime and read the required upgrade guides**

```bash
node --version
```

Expected: >=22.12.0.

Read:

- `inspirations-farm-app/node_modules/next/dist/docs/01-app/01-getting-started/18-upgrading.md`
- `inspirations-farm-app/node_modules/next/dist/docs/01-app/02-guides/upgrading/version-16.md`

Confirm the repository has no custom webpack config and already uses async-compatible App Router patterns. If a required migration is discovered, stop and add an explicit task before changing versions.

- [ ] **Step 2: Capture the pre-upgrade quality gate**

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
```

Expected: all PASS. Do not upgrade over a failing baseline.

- [ ] **Step 3: Apply the Node.js floor and exact Next.js versions**

First add to `package.json`:

```json
"engines": {
  "node": ">=22.12.0"
}
```

Then install so `package-lock.json` also records the engine metadata:

```bash
npm --prefix inspirations-farm-app install --save-exact next@16.5.0 eslint-config-next@16.5.0
```

Do not run the upgrade codemod automatically; the project is already on Next 16 and no task authorizes unrelated rewrites.

- [ ] **Step 4: Verify installed versions and runtime compatibility**

```bash
npm --prefix inspirations-farm-app ls next eslint-config-next sharp
node --version
```

Expected: Next and eslint-config-next 16.5.0, sharp compatible with Next's `^0.35.6` optional dependency, Node >=22.12.0.

- [ ] **Step 5: Run the post-upgrade unit/static checks**

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
```

Expected: all PASS. On failure, stop, record the error, and restore only the two packages with `npm --prefix inspirations-farm-app install --save-exact next@16.2.9 eslint-config-next@16.2.9`; do not discard other task files with `git reset` or `git checkout`.

- [ ] **Step 6: Verify build and dynamic route behavior**

```bash
npm --prefix inspirations-farm-app run build
```

Expected: PASS and the route table contains:

```text
ƒ /
ƒ /api/attachment
ƒ /api/daily
ƒ /api/github
ƒ /inspirations
ƒ /jottings
```

If any becomes static (`○`), stop and investigate data prerendering before continuing.

- [ ] **Step 7: Record and optionally commit**

Update `progress.txt` and `04-verification.md` with versions, commands and route output. Only with explicit user approval:

```bash
git add inspirations-farm-app/package.json inspirations-farm-app/package-lock.json inspirations-farm-app/progress.txt docs/plan/security-data-integrity-2026-12-07/04-verification.md
git commit -m "chore: upgrade Next.js to 16.5.0" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 4: Rendering Upgrade With Real Browser Regression

**Files:**
- Create: `inspirations-farm-app/playwright.config.ts`
- Create: `inspirations-farm-app/tests/e2e/render-regression.spec.ts`
- Create: `inspirations-farm-app/tests/e2e/fixture-globals.d.ts`
- Modify: `inspirations-farm-app/package.json`
- Modify: `inspirations-farm-app/package-lock.json`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`

**Interfaces:**
- Consumes: Task 1's isolated fixture and test-only environment.
- Produces: `npm run test:e2e`; proves Mermaid SVG, KaTeX HTML and raw-HTML non-execution before and after the rendering upgrade.

- [ ] **Step 1: Install the exact browser test dependency**

```bash
npm --prefix inspirations-farm-app install --save-dev --save-exact @playwright/test@1.65.2
npm --prefix inspirations-farm-app exec -- playwright install chromium
```

Add to `package.json` scripts:

```json
"test:e2e": "playwright test"
```

- [ ] **Step 2: Write the test-only Playwright configuration**

Create `playwright.config.ts`:

```ts
import { defineConfig } from "@playwright/test";

const required = ["TEST_GITHUB_PAT", "TEST_REPO_OWNER", "TEST_REPO_NAME"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required test variable: ${name}`);
}
if (process.env.RUN_GITHUB_INTEGRATION !== "1") {
  throw new Error("Refusing E2E without RUN_GITHUB_INTEGRATION=1");
}
if (process.env.TEST_REPO_NAME !== "inspirations-farm-test-vault") {
  throw new Error("Refusing E2E against a non-test repository");
}

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev -- --port 3100",
    url: "http://127.0.0.1:3100/inspirations",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      GITHUB_PAT: process.env.TEST_GITHUB_PAT!,
      REPO_OWNER: process.env.TEST_REPO_OWNER!,
      REPO_NAME: process.env.TEST_REPO_NAME!,
      APP_PIN: "1234",
      ATTACHMENTS_DIR: "Assets/Sources",
      DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
      NEXT_PUBLIC_SENTRY_DSN: "",
    },
  },
});
```

- [ ] **Step 3: Write the characterization test**

Create `tests/e2e/render-regression.spec.ts`:

```ts
import { test, expect } from "@playwright/test";

test("renders Mermaid and KaTeX without executing raw HTML", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/inspirations");
  await page.getByPlaceholder("农场密钥").fill("1234");
  await page.getByRole("button", { name: "进入农场" }).click();

  await expect(page.getByText("Render fixture", { exact: true })).toBeVisible();
  await expect(page.locator(".mermaid-diagram svg").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".katex").first()).toBeVisible();
  await expect(page.getByText("图表渲染失败，请检查 Mermaid 语法")).toHaveCount(0);
  await expect(page.locator("img[onerror]")).toHaveCount(0);
  expect(await page.evaluate(() => window.__fixtureXss)).toBeUndefined();
  expect(pageErrors).toEqual([]);
});
```

Create `tests/e2e/fixture-globals.d.ts` so the generated `next-env.d.ts` remains untouched:

```ts
export {};

declare global {
  interface Window {
    __fixtureXss?: number;
  }
}
```

- [ ] **Step 4: Run the characterization test before the rendering upgrade**

```bash
RUN_GITHUB_INTEGRATION=1 \
TEST_REPO_OWNER="$TEST_REPO_OWNER" \
TEST_REPO_NAME=inspirations-farm-test-vault \
TEST_GITHUB_PAT="$TEST_GITHUB_PAT" \
npm --prefix inspirations-farm-app run test:e2e
```

Expected: PASS. If the pre-upgrade test fails, fix the harness or record the pre-existing rendering defect before changing versions.

- [ ] **Step 5: Apply the exact rendering versions**

```bash
npm --prefix inspirations-farm-app install --save-exact mermaid@12.4.1 katex@0.19.1
npm --prefix inspirations-farm-app update dompurify sharp
```

Expected `npm ls` versions: Mermaid 12.4.1, DOMPurify 3.5.1, KaTeX 0.19.1, sharp 0.35.6 or a later patched release allowed by Next.

- [ ] **Step 6: Run browser and static regression after the upgrade**

```bash
RUN_GITHUB_INTEGRATION=1 \
TEST_REPO_OWNER="$TEST_REPO_OWNER" \
TEST_REPO_NAME=inspirations-farm-test-vault \
TEST_GITHUB_PAT="$TEST_GITHUB_PAT" \
npm --prefix inspirations-farm-app run test:e2e
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
```

Expected: all PASS. On failure, stop and record the actual error; do not weaken the raw-HTML assertion or hide Mermaid errors.

- [ ] **Step 7: Record and optionally commit**

Update `04-verification.md` with browser, dependency and build evidence. Only with explicit user approval:

```bash
git add inspirations-farm-app/playwright.config.ts inspirations-farm-app/tests/e2e/render-regression.spec.ts inspirations-farm-app/tests/e2e/fixture-globals.d.ts inspirations-farm-app/package.json inspirations-farm-app/package-lock.json docs/plan/security-data-integrity-2026-12-07/04-verification.md
git commit -m "chore: upgrade markdown rendering dependencies" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 5: Dependency Hygiene and Phase 0 Acceptance

**Files:**
- Modify: `inspirations-farm-app/package.json`
- Modify: `inspirations-farm-app/package-lock.json`
- Modify: `inspirations-farm-app/progress.txt`
- Modify: `inspirations-farm-app/lessons.md`
- Modify: `docs/plan/security-data-integrity-2026-12-07/04-verification.md`

**Interfaces:**
- Consumes: all previous Phase 0 deliverables.
- Produces: a reviewed dependency baseline and an explicit Phase 0 pass/fail decision; no production release authorization.

- [ ] **Step 1: Move the component CLI out of production dependencies**

Verify no runtime source imports the `shadcn` package:

```bash
git grep -n -E "from ['\"]shadcn['\"]|require\(['\"]shadcn['\"]\)" -- inspirations-farm-app/src || true
```

Expected: no matches.

Run:

```bash
npm --prefix inspirations-farm-app install --save-dev --save-exact shadcn@4.24.1
```

- [ ] **Step 2: Verify the complete runtime/toolchain compatibility matrix**

```bash
node --version
npm --prefix inspirations-farm-app ls next react react-dom mermaid dompurify katex sharp shadcn @playwright/test
```

Expected: Node >=22.12.0; Next 16.5.0; Mermaid 12.4.1; DOMPurify 3.5.1; KaTeX 0.19.1; sharp >=0.35.6; shadcn 4.24.1 in devDependencies; Playwright 1.65.2.

Before any deployment, read the Vercel project's Node version. If it is below 22.12.0, stop and present the required project-setting choice to the user; do not change cloud settings automatically.

- [ ] **Step 3: Run and classify the dependency audit**

```bash
npm --prefix inspirations-farm-app audit --omit=dev
npm --prefix inspirations-farm-app audit
```

Record every remaining direct runtime critical/high advisory in `04-verification.md` with: advisory URL, installed version, dependency path, applicable application path, fixed version, and pass/fail decision.

Expected acceptance: zero critical advisories and no unmitigated applicable runtime high advisory. Remaining moderate/low or tool-only advisories must be listed with a written applicability reason. Do not run `npm audit fix --force`.

- [ ] **Step 4: Run the complete Phase 0 quality gate**

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
RUN_GITHUB_INTEGRATION=1 \
TEST_REPO_OWNER="$TEST_REPO_OWNER" \
TEST_REPO_NAME=inspirations-farm-test-vault \
TEST_GITHUB_PAT="$TEST_GITHUB_PAT" \
npm --prefix inspirations-farm-app run test:github
RUN_GITHUB_INTEGRATION=1 \
TEST_REPO_OWNER="$TEST_REPO_OWNER" \
TEST_REPO_NAME=inspirations-farm-test-vault \
TEST_GITHUB_PAT="$TEST_GITHUB_PAT" \
npm --prefix inspirations-farm-app run test:e2e
```

Expected: all PASS. Record exact output; a skipped command is `not-run`, never `passed`.

- [ ] **Step 5: Close the phase records**

Update `progress.txt`:

```text
Done
- Phase 0: isolated GraphQL capability, fixtures, dependency baseline and browser regression

Doing
- Phase 0 review only

Next
- Write and review phase-1-implementation-plan.md

Bugs
- All production findings remain open until their owning phase supplies passing evidence
```

Append to `lessons.md` only lessons actually learned from executed failures, in `Symptom → Cause → Prevention` format. Do not invent entries to fill the file.

Update `04-verification.md` with the final dependency matrix, audit classification and a clear `Phase 0: passed` only if every required command passed. Otherwise use `Phase 0: failed` and stop.

- [ ] **Step 6: Optionally commit the accepted Phase 0 baseline**

Only with explicit user approval:

```bash
git add inspirations-farm-app/package.json inspirations-farm-app/package-lock.json inspirations-farm-app/progress.txt inspirations-farm-app/lessons.md docs/plan/security-data-integrity-2026-12-07/04-verification.md
git commit -m "chore: complete security foundation baseline" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

## Phase 0 Completion Gate

Phase 0 is complete only when:

- The exact isolated repository accepted a GraphQL commit and read-back verification passed.
- Wrong repository, missing opt-in and missing HEAD all failed before mutation.
- Fixture contracts and all existing tests pass.
- Next dynamic routes remain dynamic.
- Browser Mermaid/KaTeX/raw-HTML checks pass before and after upgrades.
- Dependency audit has zero critical and no unmitigated applicable runtime high advisory.
- `progress.txt`, `lessons.md` and `04-verification.md` contain actual outcomes.

After these conditions are met, write `phase-1-implementation-plan.md` through the writing-plans workflow and obtain the user's review before implementing authentication.
