import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const TEST_ORIGIN = "http://localhost:3120";
const TEST_AUTH_SECRET = "test-auth-secret-0123456789abcdef0123456789";
const CORE_ORIGIN = "http://127.0.0.1:3111";
const READ_TOKEN = "e2e-research-read";
const WRITE_TOKEN = "e2e-research-write";
const CORE_ROOT = join(mkdtempSync(join(tmpdir(), "farm-research-e2e-")), "store");
// Explicit local repository substitute (never a dummy credential pointing at GitHub).
const LOCAL_VAULT = "http://127.0.0.1:3188";
import { mkdirSync } from "node:fs";
mkdirSync(CORE_ROOT, { mode: 0o700 });
const RESEARCH_MODE = process.env.RESEARCH_E2E_MODE ?? "enabled";

function appEnv() {
  const base: Record<string, string> = {
    GITHUB_API_BASE_URL: LOCAL_VAULT,
    GITHUB_GRAPHQL_URL: `${LOCAL_VAULT}/graphql`,
    GITHUB_PAT: "local-substitute-unused",
    REPO_OWNER: "synthetic",
    REPO_NAME: "synthetic",
    REPO_BRANCH: "main",
    APP_PIN: "1234",
    APP_ORIGIN: TEST_ORIGIN,
    AUTH_SECRET: TEST_AUTH_SECRET,
    AUTH_SESSION_VERSION: "1",
    TRUST_PROXY_IP_HEADERS: "1",
    UPSTASH_REDIS_REST_URL: "http://127.0.0.1:3121",
    UPSTASH_REDIS_REST_TOKEN: "test-upstash-token",
    ATTACHMENTS_DIR: "Assets/Sources",
    DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
    NEXT_PUBLIC_SENTRY_DSN: "",
    FARM_NEXT_DIST_DIR: ".next-research",
  };
  if (RESEARCH_MODE === "enabled" || RESEARCH_MODE === "readonly") {
    base.FARM_RESEARCH_ENABLED = "1";
    base.FARM_CORE_BASE_URL = CORE_ORIGIN;
    base.FARM_RESEARCH_READ_TOKEN = READ_TOKEN;
    if (RESEARCH_MODE === "enabled") {
      base.FARM_RESEARCH_WRITE_ENABLED = "1";
      base.FARM_RESEARCH_WRITE_TOKEN = WRITE_TOKEN;
    }
  }
  return base;
}

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /research-.*\.spec\.ts/,
  workers: 1,
  reporter: "list",
  outputDir: ".next-research/test-results",
  use: {
    baseURL: TEST_ORIGIN,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node tests/support/local-vault-stub.mjs 3188",
      url: `${LOCAL_VAULT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "node tests/support/mock-upstash-server.mjs 3121",
      url: "http://127.0.0.1:3121/__health",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `python3 -B tests/support/research-core-host.py ${JSON.stringify(CORE_ROOT)} 3111`,
      url: `${CORE_ORIGIN}/live`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        FARM_RESEARCH_READ_TOKEN: READ_TOKEN,
        FARM_RESEARCH_WRITE_TOKEN: WRITE_TOKEN,
      },
    },
    {
      command: "npm run build && npm run start -- --port 3120",
      url: `${TEST_ORIGIN}/login`,
      reuseExistingServer: false,
      timeout: 240_000,
      env: appEnv(),
    },
  ],
});
