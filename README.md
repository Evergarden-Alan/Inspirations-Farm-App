# Inspirations Farm

A personal inspiration, daily journal, and task dashboard backed by a private GitHub repository used as an Obsidian vault. The app runs on Next.js 16 App Router (React 19, Tailwind v4).

## Current Status

- Baseline security/data-integrity phases **S0–S4** are implemented and verified locally.
- Product work packages A/B/C are **not enabled** in this baseline.
- Optional model/agent features are not part of this app; the daily rollover job is an external Hermes task (see below).
- Production deployment, Vercel WAF/Upstash configuration, real-device checks, and the next 07:30 production Hermes run are **not verified by this repository's local test evidence**.

## Real Routes

| Route | Method | Purpose |
|---|---|---|
| `/` | GET | Today's daily dashboard (daily journal only; never scans the inspiration library) |
| `/jottings` | GET | Today's jottings |
| `/inspirations` | GET | Active inspiration feed (bounded concurrent reads) |
| `/login` | GET | Public login page |
| `/api/auth/unlock` | POST | Same-origin PIN unlock; sets HttpOnly session cookie |
| `/api/auth/logout` | POST | Clears session cookie |
| `/api/daily?date=YYYY-MM-DD` | GET | Read one daily journal |
| `/api/github` | GET | Read active inspirations; `?archived=1` reads archived items |
| `/api/attachment?file=...` | GET | Private attachment proxy |
| `/api/operations` | POST | **The only business write endpoint** |
| `/api/operations/[operationId]` | GET | Look up an operation receipt/status |

The legacy mutation methods (`POST/PUT/DELETE /api/daily`, `/api/github`, `/api/attachment`) are removed. Legacy Contents write helpers and the Vercel cron rollover endpoint are not present.

## Authentication and Boundaries

- Browser access requires a signed server session cookie (`farm_session`, HttpOnly, SameSite=Lax, Secure in production); the PIN is verified server-side and is never stored in browser storage.
- Login failures are rate limited per IP and globally through Upstash Redis; missing/malformed rate-limit state fails closed.
- Same-origin checks protect mutations; all API reads require a valid session before touching GitHub.
- All writes go through `POST /api/operations` with a UUID `operationId`, canonical request digest, `baseRevision` checks, and one atomic `createCommitOnBranch` GraphQL commit. Unknown outcomes return `pending_verification` and are never blindly replayed.
- The service worker caches only static assets and a public offline page; private responses use `Cache-Control: private, no-store`.

## Logical Day and Journal Responsibility

- The logical day boundary is **04:00 Asia/Shanghai**. Between 00:00 and 03:59 the app still reads/writes the previous date.
- Crossing 04:00 shows a notice; the view date switches only after the user clicks it.
- The external Hermes task on Debian owns the 07:30 Beijing-time daily rollover/carry-over. The deployed task and its prompt/script are managed outside this repository; `ops/hermes/farm_rollover.py` is the reviewed source copy and `docs/plan/inspirations-farm-v2/2026-12-23-s3-rollover.md` records its isolated replay evidence. The production 07:30 run is not verified here. This app has no built-in cron and does not modify the external task.
- See `inspirations-farm-app/CLAUDE.md` for code structure and `inspirations-farm-app/progress.txt` / `lessons.md` for current execution state and failure-prevention rules.

## Sentry Status

`src/lib/sentry.ts` is a console-only placeholder: it does **not** install `@sentry/nextjs` and does not send events to Sentry even if `NEXT_PUBLIC_SENTRY_DSN` is set. Treat production error reporting as console logs unless a real SDK is separately reviewed and authorized.

## Recovery and Rollback

See `docs/plan/inspirations-farm-v2/recovery.md` for the full procedure and degradation matrix. Summary:

1. Stop new writes/automation (including any external Hermes schedule through its owner); keep pending operation receipts and `pending_verification` items.
2. Do not rewrite Git history or delete task block IDs (`^if-<uuid>`). Restore vault content through a new recovery commit; keep notes, media references in `Assets/Sources`, and templates together.
3. Browser-local drafts/focus state, environment secrets, and Upstash rate-limit state are not stored in the vault and must be handled separately.
4. Recovery does not automatically send messages or run tasks; re-run S0–S3 checks before resuming writes.

## Local Development and Verification

```bash
npm --prefix inspirations-farm-app install
npm --prefix inspirations-farm-app run dev
```

Quality gate (from the repository root):

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
npm --prefix inspirations-farm-app run test:recovery
python3 -B -m unittest discover -s ops/hermes -v
```

Integration/E2E requires explicit isolated test credentials (`RUN_GITHUB_INTEGRATION=1`, exact `TEST_REPO_NAME=inspirations-farm-test-vault`, `TEST_*` variables; never the real vault). See `inspirations-farm-app/.env.example`.

Docs: [简体中文](README.zh-CN.md) · `docs/plan/security-data-integrity-2026-12-07/` · `docs/plan/inspirations-farm-v2/`.
