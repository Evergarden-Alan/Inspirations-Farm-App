# Lessons

## Existing green tests do not cover API or SSR safety
- Symptom: 56 tests, typecheck, lint and build pass while privacy and wrong-write reproductions fail.
- Cause: previous coverage concentrated on pure happy-path utilities.
- Prevention: every reviewed bug starts with an exact fixture and an owning regression test.

## Network replay is not universally safe
- Symptom: create/append operations can be duplicated after a lost response.
- Cause: the same retry default was applied to every HTTP method.
- Prevention: mutations must declare idempotency before automatic retry is enabled.

## Do not use real-vault writes for verification
- Symptom: local .env points at the same vault used by production.
- Cause: development and production persistence were shared.
- Prevention: integration scripts accept only TEST_* variables and the exact isolated repository name.

## Next.js dev blocks cross-origin dev resources and prevents hydration
- Symptom: Playwright at `http://127.0.0.1:3100` timed out at the PIN lock screen; the input accepted `1234` but the button stayed disabled and Mermaid stayed on “正在绘制图表...”.
- Cause: Next.js 16 dev blocks dev resources/HMR for a host not in `allowedDevOrigins`, so the client bundle never hydrated.
- Prevention: use `http://localhost` for Playwright `baseURL`/`webServer.url` (or explicitly configure `allowedDevOrigins`), and verify hydration before blaming rendering code.

## Relative npm --prefix points at the wrong tree after a cd
- Symptom: `npm --prefix inspirations-farm-app install` created a nested `inspirations-farm-app/inspirations-farm-app` with its own `package.json` and `node_modules`.
- Cause: the shell working directory had persisted inside the app directory while the prefix remained relative.
- Prevention: run package commands from the repository root or pass an absolute `--prefix` path.

## Streaming server redirect returns HTTP 200
- Symptom: unauthenticated `GET /` returned HTTP 200 with a redirect instruction instead of 307; the browser eventually reached `/login`.
- Cause: `requirePageAuth()` calls `redirect()` during streamed server rendering after the status was already committed.
- Prevention: keep page-level auth as the security boundary, add `src/proxy.ts` for an HTTP-level redirect, and assert the HTTP status in E2E.
