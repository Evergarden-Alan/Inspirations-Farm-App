import { defineConfig } from "@playwright/test";

// Local substitute only: no remote GitHub, no real credentials.
const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://127.0.0.1:3101";
const GITHUB = "http://127.0.0.1:3102";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: [/a1a-today\.spec\.ts/, /a1b-capture\.spec\.ts/, /a1-mobile-fixes\.spec\.ts/, /discover\.spec\.ts/],
  workers: 1,
  reporter: "list",
  use: { baseURL: ORIGIN, trace: "retain-on-failure" },
  webServer: [
    {
      command: `node tests/support/local-github-stub.mjs 3102`,
      url: `${GITHUB}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "node tests/support/mock-upstash-server.mjs 3101",
      url: `${UPSTASH}/__health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "npm run build && npm run start -- --port 3100",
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
      },
    },
  ],
});
