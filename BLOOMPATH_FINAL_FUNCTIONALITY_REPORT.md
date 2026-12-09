# BloomPath final functionality report

## Summary

BloomPath contains source implementations for teacher, student, parent,
learning-progress, review, messaging, and notification flows. The repository
defines 13 learning activities. This pass added an optional teacher-configured
daily student learning-time limit with database enforcement.

**No authenticated end-to-end flow was verified.** Docker Desktop and WSL 2
are not installed, the current Windows account is not an administrator, and
the migration chain requires a reviewed baseline for five pre-existing tables.
No local or production Supabase database was started or contacted.

## Feature results

| Feature | Result | What was actually verified |
|---|---|---|
| Teacher signup, login, logout | **Not verified end-to-end** | Teacher login page rendered. No Auth account or session was created. |
| Teacher dashboard and separate classrooms | **Not verified** | Source and automated mocks exist; no teacher data or RLS isolation was exercised. |
| Add, view, archive, restore, delete students | **Not verified against a database** | No student row was created or changed. |
| Student classroom-code login | **UI only** | Student login page and keypad rendered. No classroom lookup or student session was created. |
| Student dashboard and all 13 activities | **Source present; play not tested** | The activity catalog defines 13 ordered activities. None was played with an authenticated learner. |
| Completion, retries, stars, progress persistence | **Not verified end-to-end** | Client and SQL paths exist, but no database write/read or logout/login persistence was observed. |
| Parent login and linked child access | **UI/source only** | Parent login and dashboard code exist; account creation, linked-child isolation, and read-only access were not tested. |
| Teacher-parent messaging, reviews, notifications | **Not verified end-to-end** | Source and mocked/static tests exist; Supabase authorization and persistence were not exercised. |
| Daily screen-time restrictions | **Implemented in source; database behavior unverified** | Added teacher settings, a per-page timer, RPCs, and SQL triggers. Unit and migration-contract tests pass, but the migration was not executed. |
| Accessibility, audio, responsive layout | **Partially tested** | Home/settings pages rendered. No horizontal overflow was measured at 320, 375, 768, or 1280px on home, or 320px on settings. Browser speech was not audibly verified. |

The UI smoke test used Vite with a dummy Supabase key and a loopback-only
`http://127.0.0.1:54321` URL. It rendered teacher, parent, and student login
pages, confirmed that direct activity access returns to student login, and
observed no browser console/page errors or failed requests. It made no Auth or
database calls; this is not an end-to-end test.

## Changes and test results

- Added optional daily limits per student. `NULL` remains unlimited; teacher
  choices are 15, 30, 45, 60, 90, or 120 minutes. The database RPC accepts
  5–240 minutes. Limits reset at midnight UTC.
- Added SQL checks on learning-session updates and progress writes. Progress
  writes require a recorded learning session when a limit is configured.
  Learning-time estimates use heartbeats and a two-minute interruption cap;
  concurrent overlapping sessions are counted once.
- Added focused client and migration-contract tests.
- `npm test`: **passed**, 127 tests in 11 files.
- Focused screen-time/service/migration tests: **passed**, 67 tests.
- `npm run build`: **passed**.

These are code-level checks. They do not prove the new SQL compiles/runs on
Supabase or that Auth, RLS, RPCs, the Edge Function, and data persistence work.

## Database and production status

- Added migration: `supabase/migrations/20261210000000_teacher_controlled_daily_time_limit.sql`.
- **Do not apply it to production yet.** It needs a disposable local or staging
  run and the full role-isolation/time-limit tests first.
- The repository's first migration assumes `profiles`, `students`,
  `student_access`, `progress`, and `invite_codes` already exist with required
  columns. No verified baseline for a fresh local database is present.
- No migration was run. Production schema, policies, data, and migration
  history were not queried or changed. No Edge Function was deployed.

## Remaining work before a verified demo

1. Install WSL 2 and Docker Desktop using an administrator account.
2. Obtain a reviewed, sanitized local-only base-schema fixture. Do not copy
   production student, parent, progress, or Auth data.
3. Apply and test migrations on the disposable local stack, including the new
   daily-limit migration; serve the parent-account Edge Function locally.
4. Run the manual checklist in
   [BLOOMPATH_DEMO_GUIDE.md](./BLOOMPATH_DEMO_GUIDE.md), especially two-teacher
   isolation, parent-child isolation, star persistence, and time-limit
   enforcement.

See [BLOOMPATH_REMAINING_ISSUES.md](./BLOOMPATH_REMAINING_ISSUES.md) for the
blockers and [BLOOMPATH_LOCAL_SETUP_GUIDE.md](./BLOOMPATH_LOCAL_SETUP_GUIDE.md)
for safe setup instructions.
