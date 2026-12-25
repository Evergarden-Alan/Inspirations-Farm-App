import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const ORIGIN = "http://localhost:3103";
const UPSTASH = "http://127.0.0.1:3104";
const GITHUB = "http://127.0.0.1:3105";
const CORE = "http://127.0.0.1:3110";
const CORE_ROOT = mkdtempSync(join(tmpdir(), "farm-discover-local-"));
const READ = "discover-e2e-read-token-0123456789";
const WRITE = "discover-e2e-write-token-0123456789";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /discover-enabled\.spec\.ts/,
  workers: 1,
  reporter: "list",
  use: { baseURL: ORIGIN, trace: "retain-on-failure" },
  webServer: [
    {
      command: "node tests/support/local-github-stub.mjs 3105",
      url: `${GITHUB}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "node tests/support/mock-upstash-server.mjs 3104",
      url: `${UPSTASH}/__health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `python3 -B tests/support/discover-core-host.py ${JSON.stringify(CORE_ROOT)} 3110`,
      url: `${CORE}/live`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { FARM_FEED_READ_TOKEN: READ, FARM_FEED_WRITE_TOKEN: WRITE },
    },
    {
      command: "npm run build && npm run start -- --port 3103",
      url: `${ORIGIN}/login`,
      reuseExistingServer: false,
      timeout: 240_000,
      env: {
        GITHUB_API_BASE_URL: GITHUB,
        GITHUB_GRAPHQL_URL: `${GITHUB}/graphql`,
        GITHUB_PAT: "local-stub-unused",
        REPO_OWNER: "synthetic",
        REPO_NAME: "synthetic",
        REPO_BRANCH: "main",
        APP_PIN: "1234",
        APP_ORIGIN: ORIGIN,
        AUTH_SECRET: "test-auth-secret-0123456789abcdef0123456789",
        AUTH_SESSION_VERSION: "1",
        TRUST_PROXY_IP_HEADERS: "1",
        UPSTASH_REDIS_REST_URL: UPSTASH,
        UPSTASH_REDIS_REST_TOKEN: "test-upstash-token",
        ATTACHMENTS_DIR: "Assets/Sources",
        DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
        NEXT_PUBLIC_SENTRY_DSN: "",
        FARM_FEED_ENABLED: "1",
        FARM_FEED_WRITE_ENABLED: "1",
        FARM_CORE_BASE_URL: CORE,
        FARM_FEED_READ_TOKEN: READ,
        FARM_FEED_WRITE_TOKEN: WRITE,
      },
    },
  ],
});
