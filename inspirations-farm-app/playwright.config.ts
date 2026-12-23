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

const TEST_ORIGIN = "http://localhost:3100";
const TEST_AUTH_SECRET = "test-auth-secret-0123456789abcdef0123456789";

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
      command: "node tests/support/mock-upstash-server.mjs 3101",
      url: "http://localhost:3101/__health",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "npm run dev -- --port 3100",
      url: `${TEST_ORIGIN}/login`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        GITHUB_PAT: process.env.TEST_GITHUB_PAT!,
        REPO_OWNER: process.env.TEST_REPO_OWNER!,
        REPO_NAME: process.env.TEST_REPO_NAME!,
        APP_PIN: "1234",
        APP_ORIGIN: TEST_ORIGIN,
        AUTH_SECRET: TEST_AUTH_SECRET,
        AUTH_SESSION_VERSION: "1",
        UPSTASH_REDIS_REST_URL: "http://localhost:3101",
        UPSTASH_REDIS_REST_TOKEN: "test-upstash-token",
        ATTACHMENTS_DIR: "Assets/Sources",
        DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
        NEXT_PUBLIC_SENTRY_DSN: "",
      },
    },
  ],
});
