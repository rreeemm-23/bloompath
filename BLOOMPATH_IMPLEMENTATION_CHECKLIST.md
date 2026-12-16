# BloomPath implementation checklist

Confirmed working directory: `C:\Users\kadee\Downloads\community project\BloomPath-Upload`

Pre-change checks completed on 2026-12-15:

- Git worktree was clean on branch `main` at `76c7394` (`Initial BloomPath commit`).
- `.env.local` was inspected without printing values. It contains `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`; it remains untouched and ignored by Git.
- No existing backup artifact was found in the project. Created `.codex-backups/BloomPath-pre-implementation-2026-12-15.zip`; verified that it contains `index.html` and 88 entries, with `.env*`, `.git`, `node_modules`, `dist`, and the backup folder excluded.
- Inspected the 15 ordered SQL migrations, Supabase configuration and setup notes, app folder structure, package scripts, existing functionality report, production audit, and remaining-issues report.
- Live Supabase schema and migration history have not been independently queried. Do not apply or mark migrations on a remote database without a verified read-only snapshot and explicit approval for data-affecting changes.

## Work stages

- [x] Confirm the correct project folder and preserve the starting Git state.
- [x] Inspect environment configuration without revealing secrets.
- [x] Create and verify a source recovery archive.
- [x] Inspect local migrations and documented database architecture and risks.
- [x] Save this checklist before implementation changes.
- [x] Inspect all current UI flows, activity catalog and engines, authentication/session code, Supabase calls, assets, and tests; record baseline behavior in the existing reports.
- [x] Identify achievable fixes and implementation sequence while preserving BloomPath's established design and existing features.
- [x] Implement application and database migration changes that are safe to prepare locally; do not invent secrets or alter live data.
- [x] Run requested unit tests and production build; fix relevant failures. Final result: 13 files and 132 tests passed; Vite production build succeeded.
- [x] Perform available browser interaction checks and report unavailable service-dependent checks accurately. Unauthenticated student screen visually checked; authenticated Supabase flows remain unverified.
- [x] Update implementation, database, demo, AI handover, test, and README documentation based on actual results.
- [x] Create and verify the final source ZIP, excluding secrets, `.git`, dependencies, generated build output, and backup archive.
- [x] Update this checklist and final report with completed items, blockers, and exact next steps.

## Key constraints and risks

- Student name-and-character access is low assurance. Preserve server-side classroom scoping and do not describe avatar selection as identity authentication.
- AI responses require a real provider key and a secure server-side integration; never put provider secrets in frontend configuration.
- Existing migrations assume a pre-existing base schema. The chain includes broad policy replacement, answer-key deletion/reseeding, session changes, role backfills, and desk assignment. Treat remote application as blocked until database state is reconciled.
- Existing source documentation says local JavaScript tests mock Supabase and cannot prove deployed RLS, RPC, Auth, Edge Function, or persistence behavior.
- No production database mutation, account creation, or external message is authorized by this implementation checklist.

## Final delivery status

- Final source bundle: `BLOOMPATH_FINAL_PROJECT.zip` (contents verified; excludes `.env*`, `.git`, `node_modules`, `dist`, and `.codex-backups`).
- Test/build evidence: `BLOOMPATH_TEST_REPORT.md`.
- Remaining setup and verification: configure local Supabase, reconcile its actual schema/migration history, apply migrations to a disposable local/staging database, and run the manual checks in `BLOOMPATH_DEMO_GUIDE.md`. Bloom Buddy additionally requires the server-side OpenAI key and verified account-level zero-data-retention setting before deployment.
