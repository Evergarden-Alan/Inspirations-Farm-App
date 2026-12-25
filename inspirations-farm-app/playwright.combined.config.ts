import { defineConfig } from "@playwright/test";

// Isolated combined suite: fixed schedule + jobs + research enabled, local substitutes only.
const ORIGIN = "http://localhost:3130";
const UPSTASH = "http://127.0.0.1:3132";
const CORE = "http://127.0.0.1:3131";
const LOCAL_GITHUB = "http://127.0.0.1:3190";
const CREDENTIALS = {
  FARM_RESEARCH_READ_TOKEN: "e2e-research-read",
  FARM_RESEARCH_WRITE_TOKEN: "e2e-research-write",
};

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: [/a1c-agenda\.spec\.ts/, /three-domain\.spec\.ts/],
  workers: 1,
  reporter: "list",
  timeout: 20_000,
  use: { baseURL: ORIGIN, actionTimeout: 5000, trace: "retain-on-failure" },
  webServer: [
    {
      command: "node tests/support/local-github-stub.mjs 3190",
      url: `${LOCAL_GITHUB}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "node tests/support/mock-upstash-server.mjs 3132",
      url: `${UPSTASH}/__health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "python3 -B tests/support/combined-core-host.py",
      url: `${CORE}/live`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: CREDENTIALS,
    },
    {
      command: "npm run build && npm run start -- --hostname 127.0.0.1 --port 3130",
      url: `${ORIGIN}/login`,
      reuseExistingServer: false,
      timeout: 240_000,
      env: {
        FARM_NEXT_DIST_DIR: ".next-research",
        APP_ORIGIN: ORIGIN,
        APP_PIN: "1234",
        AUTH_SESSION_VERSION: "1",
        TRUST_PROXY_IP_HEADERS: "1",
        AUTH_SECRET: "test-auth-secret-0123456789abcdef0123456789",
        GITHUB_API_BASE_URL: LOCAL_GITHUB,
        GITHUB_GRAPHQL_URL: `${LOCAL_GITHUB}/graphql`,
        GITHUB_PAT: "local-stub-unused",
        REPO_OWNER: "synthetic",
        REPO_NAME: "synthetic",
        REPO_BRANCH: "main",
        UPSTASH_REDIS_REST_URL: UPSTASH,
        UPSTASH_REDIS_REST_TOKEN: "test-upstash-token",
        ATTACHMENTS_DIR: "Assets/Sources",
        DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
        FARM_CORE_BASE_URL: CORE,
        FARM_RESEARCH_ENABLED: "1",
        FARM_RESEARCH_WRITE_ENABLED: "1",
        ...CREDENTIALS,
        FARM_FEED_ENABLED: "1",
        FARM_FEED_WRITE_ENABLED: "1",
        FARM_FEED_READ_TOKEN: "test-fr",
        FARM_FEED_WRITE_TOKEN: "test-fw",
        FARM_EXTRAS_ENABLED: "1",
        FARM_SCHEDULE_ENABLED: "1",
        FARM_CORE_READ_TOKEN: "read",
        FARM_CORE_WRITE_TOKEN: "write",
      },
    },
  ],
});
