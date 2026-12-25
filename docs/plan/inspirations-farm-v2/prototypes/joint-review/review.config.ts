import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dual = process.env.PROBE_GROUP === 'dual';
const baseURL = 'http://localhost:3120';
const coreURL = 'http://127.0.0.1:3111';
const vault = 'http://127.0.0.1:3188';
const mockRedis = 'http://127.0.0.1:3121';
const root = mkdtempSync(join(tmpdir(), 'review-core-'));
const credentials = { FARM_RESEARCH_READ_TOKEN: 'e2e-research-read', FARM_RESEARCH_WRITE_TOKEN: 'e2e-research-write' };
const common = {
  APP_ORIGIN: baseURL, APP_PIN: '1234', AUTH_SESSION_VERSION: '1', TRUST_PROXY_IP_HEADERS: '1',
  AUTH_SECRET: 'test-auth-secret-0123456789abcdef0123456789',
  GITHUB_API_BASE_URL: vault, GITHUB_GRAPHQL_URL: `${vault}/graphql`, GITHUB_PAT: 'unused-local',
  REPO_OWNER: 'synthetic', REPO_NAME: 'synthetic', REPO_BRANCH: 'main',
  UPSTASH_REDIS_REST_URL: mockRedis, UPSTASH_REDIS_REST_TOKEN: 'test-upstash-token',
  ATTACHMENTS_DIR: 'Assets/Sources', DIARY_TEMPLATE_PATH: 'Templates/Diary_Template.md',
  FARM_CORE_BASE_URL: coreURL, FARM_RESEARCH_ENABLED: '1', FARM_RESEARCH_WRITE_ENABLED: '1', ...credentials,
};
const extra = {
  FARM_FEED_ENABLED: '1', FARM_FEED_WRITE_ENABLED: '1', FARM_FEED_READ_TOKEN: 'test-fr',
  FARM_FEED_WRITE_TOKEN: 'test-fw', FARM_EXTRAS_ENABLED: '1', FARM_SCHEDULE_ENABLED: '1',
  FARM_CORE_READ_TOKEN: 'read', FARM_CORE_WRITE_TOKEN: 'write',
};
export default defineConfig({
  testDir: './tests/e2e', testMatch: dual ? '**/dual.spec.ts' : '**/joint.spec.ts', workers: 1,
  reporter: 'list', timeout: 15000, use: { baseURL, actionTimeout: 5000 },
  webServer: [
    {command:'node vault.cjs', url: vault+'/health', reuseExistingServer:false},
    {command:'node tests/support/mock-upstash-server.mjs 3121', url: mockRedis+'/__health', reuseExistingServer:false},
    {command: dual ? 'python3 -B combined.py' : `python3 -B tests/support/research-core-host.py ${JSON.stringify(join(root,'store'))} 3111`,
      url:coreURL+'/live', env:credentials, reuseExistingServer:false},
    {command:'npm run start -- --hostname 127.0.0.1 --port 3120', url:baseURL+'/login',
      env:dual ? {...common, ...extra} : common, reuseExistingServer:false},
  ],
});
