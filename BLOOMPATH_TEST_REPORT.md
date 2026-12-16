# BloomPath test report

## Automated checks

Re-run on 2026-12-15 from `C:\Users\kadee\Downloads\community project\BloomPath-Upload` after recovering a damaged dashboard source file:

- `npm test -- --maxWorkers=1` — passed: **13 test files, 132 tests**.
- `npm run build` — passed: Vite 7.3.8 transformed 80 modules and generated the six-page production build in `dist/`.

The first re-run found `js/dashboard-page.js` had become a file of NUL bytes: both test failures referenced its empty contents, and Vite rejected it at byte zero. The valid source was recovered from the pre-existing `BLOOMPATH_FINAL_PROJECT.zip`; the checks above were run again after that recovery. The refreshed `BLOOMPATH_FINAL_PROJECT.zip` was opened and checked: 89 files, required docs and Supabase files present, no `.env` secret files, `.git`, `node_modules`, `dist`, or backup archive, and the archived dashboard source hash matches the working file. `.env.example` is included as a configuration template.

The tests use `happy-dom` and mocked Supabase. They validate frontend behavior and source-level migration/AI contracts; they do not execute SQL against PostgreSQL or prove deployed RLS, Auth, Edge Function, OpenAI, or persistence behavior.

## Browser check

Visually checked `pages/login.html?role=student` at the local Vite server. The unauthenticated screen displayed a teacher sign-in prompt and did not request classroom codes or secret pictures. The active authenticated teacher roster and handoff could not be tested without a configured Supabase session.

## Not tested

- Local/staging Supabase startup, migration application, migration history, database policies/RPCs, Auth, teacher/parent isolation, student session expiry, or data persistence.
- Edge Function deployment, CORS in a deployed environment, OpenAI API credentials/account privacy settings, moderation, cost/latency, or a live response.
- An end-to-end student practice session against a real Supabase project.

See [BLOOMPATH_DEMO_GUIDE.md](./BLOOMPATH_DEMO_GUIDE.md) for the next manual verification run. Do not use production for first-run tests. Do not interpret successful unit tests or builds as proof of backend enforcement.
