# Inspirations Farm — Agent Notes

Personal inspiration + daily journal app. GitHub vault = flat-file database; Next.js 16 App Router + React 19 + Tailwind v4 + shadcn (base-nova). Start each session by reading `progress.txt` and `lessons.md`.

## Architecture
- Pages: `src/app/(workspace)/page.tsx` (`/`), `jottings/page.tsx`, `inspirations/page.tsx`; `src/app/login/page.tsx`; `src/proxy.ts` provides HTTP-level auth redirect.
- Pages call `requirePageAuth()` before any loader (`src/lib/dashboard-loader.ts` -> `src/lib/data.ts`). `/` and `/jottings` read only the daily journal; `/inspirations` uses bounded concurrency reads.
- Auth: `src/lib/auth-core.ts`, `src/lib/auth.ts`, `src/lib/login-rate-limit.ts`. Server verifies PIN and sets signed HttpOnly `farm_session`; browser never stores PIN. Login rate limiting uses Upstash REST and fails closed.
- Read layer: `src/lib/github-client.ts` (no-store, bounded GET timeout/retry; no mutation retries) and `src/lib/github.ts` (parsing, bounded inspiration loading, per-file `parseError`). `read-metrics.ts` logs counts/duration/error classes only.
- Write layer: only `POST /api/operations` -> `executeOperation` (`src/lib/operation-engine.ts`) -> `src/lib/operation-definitions.ts` -> single GraphQL `createCommitOnBranch` (`github-graphql.ts`). `operationId` + canonical digest gives idempotent receipts; HEAD conflicts retry at most 3 times; unknown result returns `pending_verification` and is never blindly replayed.
- API routes: `/api/daily` GET, `/api/github` GET (`?archived=1` for archived), `/api/attachment` GET, `/api/operations` POST, `/api/operations/[operationId]` GET, auth routes. Legacy mutation handlers and Contents write helpers are gone.
- Logical day boundary is **04:00 Asia/Shanghai**; `src/lib/logical-day.ts` + `logical-day-provider.tsx` keep `viewDate` until explicit switch.
- Tasks use persistent `^if-<uuid>` IDs and strict locators (`markdown-utils.ts`); task writes are `addTask`, `addSubtask`, `setTaskDone`, `deleteTask`; `saveFocusSession` writes positive durations only. Focus v3 state in `focus-timer-state.ts`; cross-tab ownership in `focus-tab-owner.ts`.
- Markdown rendering uses react-markdown + remark-gfm/math + rehype-sanitize + KaTeX (`output: "html"`). Client event/draft helpers are `content-events.ts`, `request-generation.ts`, `date-drafts.ts`.
- `src/lib/sentry.ts` is console-only; no `@sentry/nextjs` SDK. External Hermes rollover source lives in `ops/hermes/` and is not run by this app.

## Commands (from repo root)
```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
npm --prefix inspirations-farm-app run test:recovery
python3 -B -m unittest discover -s ops/hermes -v
```
Integration/E2E requires `.env.test.local`, `RUN_GITHUB_INTEGRATION=1`, exact `TEST_REPO_NAME=inspirations-farm-test-vault`, never real vault.

## Guardrails
- Never print/commit secrets, PATs, sessions, or private note content; do not read real vault for tests.
- Every reviewed bug gets an exact fixture/regression test first; preserve raw markdown via AST/splice rather than re-serializing.
- Keep `progress.txt` / `lessons.md` updated; do not remove persistent task IDs or rewrite Git history for recovery.
