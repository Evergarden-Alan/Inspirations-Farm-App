# Inspirations Farm App

Next.js 16 App Router application for a private Obsidian-vault-backed inspiration and daily journal workspace.

## Actual Surface

- Pages: `/` (today's journal dashboard), `/jottings`, `/inspirations`, `/login`.
- Read APIs: `GET /api/daily?date=...`, `GET /api/github` (`?archived=1` for archived), `GET /api/attachment?file=...`.
- Auth: `POST /api/auth/unlock`, `POST /api/auth/logout`; signed `farm_session` HttpOnly cookie with server-side PIN verification and Upstash-backed rate limiting.
- Write API: `POST /api/operations` and `GET /api/operations/[operationId]`. Every mutation uses an `operationId`, canonical digest, `baseRevision`/HEAD check, and one atomic GraphQL `createCommitOnBranch` commit. Unknown outcomes return `pending_verification`; clients never blindly replay mutations.
- Legacy `/api/daily`, `/api/github`, `/api/attachment` mutation handlers and the old Contents write layer are removed.

## Logical Day and Data

- Logical day boundary is **04:00 Asia/Shanghai**. Crossing it shows a prompt; `viewDate` changes only by explicit user action.
- `GET /` and `/jottings` read only the daily journal; `/inspirations` loads inspiration files with bounded concurrency (default 8), per-file timeout, and per-file `parseError` isolation.
- Read errors are retried only for safe GET/HEAD requests with bounded timeout/retry; request metrics log only counts, duration, and error categories (never note content or secrets).
- Daily rollover at 07:30 Beijing time is an **external Hermes task** (source review copy in `ops/hermes/`; production scheduling/running is outside this app and not locally verified). This app has no built-in cron.

## Environment

Copy `.env.example` to `.env.local` and fill values. Required for server security: `GITHUB_PAT`, `REPO_OWNER`, `REPO_NAME`, `AUTH_SECRET` (>=32 bytes), `APP_PIN` (unlock value; never stored in browser), `APP_ORIGIN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (or fail-closed behavior). Optional: `REPO_BRANCH`, `ATTACHMENTS_DIR`, `DIARY_TEMPLATE_PATH`, `GITHUB_READ_TIMEOUT_MS`, `TRUST_PROXY_IP_HEADERS`. Set `NEXT_PUBLIC_SENTRY_DSN` only with the understanding that `src/lib/sentry.ts` currently logs to console only and does not install an SDK.

Never point local development at the real production vault for writes. Integration tests require `.env.test.local` with `RUN_GITHUB_INTEGRATION=1`, exact `TEST_REPO_NAME=inspirations-farm-test-vault`, and `TEST_*` variables.

## Commands

```bash
npm test              # node:test unit/contract suite
npm run typecheck
npm run lint
npm run build
npm run dev
npm run test:recovery # isolated synthetic recovery drill
```

From repository root prefix with `npm --prefix inspirations-farm-app ...`. Integration commands (`test:github`, `test:operations`, `test:task-operations`, `test:e2e`) require the isolated test vault environment.

## Recovery

See `docs/plan/inspirations-farm-v2/recovery.md` for stop-writes, pending receipts, Git-history-only restore, media/task-ID preservation, browser-local state boundary, and V17 degradation behavior. Sentry is console-only; there is no production error-reporting SDK in this baseline.
