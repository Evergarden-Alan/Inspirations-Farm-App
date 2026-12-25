import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const TEST_ORIGIN = "http://localhost:3103";
const TEST_AUTH_SECRET = "test-auth-secret-0123456789abcdef0123456789";
const CORE_ORIGIN = "http://127.0.0.1:3110";
const READ_TOKEN = "discover-e2e-read-token-0123456789";
const WRITE_TOKEN = "discover-e2e-write-token-0123456789";
const CORE_ROOT = mkdtempSync(join(tmpdir(), "farm-discover-core-"));

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  reporter: "list",
  use: {
    baseURL: TEST_ORIGIN,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node tests/support/mock-upstash-server.mjs 3104",
      url: "http://127.0.0.1:3104/__health",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "node tests/support/recording-github-proxy.mjs 3105",
      url: "http://127.0.0.1:3105/__health",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `python3 -B tests/support/discover-core-host.py ${JSON.stringify(CORE_ROOT)} 3110`,
      url: `${CORE_ORIGIN}/live`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        FARM_FEED_READ_TOKEN: READ_TOKEN,
        FARM_FEED_WRITE_TOKEN: WRITE_TOKEN,
      },
    },
    {
      command: "npm run build && npm run start -- --port 3103",
      url: `${TEST_ORIGIN}/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        GITHUB_PAT: process.env.TEST_GITHUB_PAT!,
        REPO_OWNER: process.env.TEST_REPO_OWNER!,
        REPO_NAME: process.env.TEST_REPO_NAME!,
        GITHUB_API_BASE_URL: "http://127.0.0.1:3105",
        GITHUB_GRAPHQL_URL: "http://127.0.0.1:3105/graphql",
        REPO_BRANCH: "main",
        APP_PIN: "1234",
        APP_ORIGIN: TEST_ORIGIN,
        AUTH_SECRET: TEST_AUTH_SECRET,
        AUTH_SESSION_VERSION: "1",
        TRUST_PROXY_IP_HEADERS: "1",
        UPSTASH_REDIS_REST_URL: "http://127.0.0.1:3104",
        UPSTASH_REDIS_REST_TOKEN: "test-upstash-token",
        ATTACHMENTS_DIR: "Assets/Sources",
        DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
        NEXT_PUBLIC_SENTRY_DSN: "",
        FARM_FEED_ENABLED: "1",
        FARM_FEED_WRITE_ENABLED: "1",
        FARM_CORE_BASE_URL: CORE_ORIGIN,
        FARM_FEED_READ_TOKEN: READ_TOKEN,
        FARM_FEED_WRITE_TOKEN: WRITE_TOKEN,
      },
    },
  ],
});
