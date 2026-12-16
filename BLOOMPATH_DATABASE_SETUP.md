# BloomPath database setup and handover

## Current state

The repository contains a chain of SQL migrations targeting an existing Supabase schema. The chain has not been run here, and the live project's schema and migration history have not been queried. Do not apply it to production as a first run.

The first migration is additive and requires five pre-existing core tables. The current machine has no staging database/schema snapshot and the configured hosted endpoint is not identified as staging. See [BLOOMPATH_STAGING_HANDOVER.md](./BLOOMPATH_STAGING_HANDOVER.md) for the read-only preflight, exact migration dependency, and access needed to prepare a baseline safely.

Some migrations replace existing RLS policies on `profiles`, `students`, `student_access`, `progress`, and `invite_codes`; others assume base tables, helper functions, roles, and trigger setup already exist. Other changes add session/progress handling, role backfills, answer-key tables, classroom assignment, and daily time limits. The final migration adds supervised student entry authorization and Bloom Buddy quota tracking. Read [supabase/README.md](./supabase/README.md) for the detailed migration effects and review queries.

## Safe setup sequence

1. Install/start Docker Desktop and WSL 2 if needed, then follow [BLOOMPATH_LOCAL_SETUP_GUIDE.md](./BLOOMPATH_LOCAL_SETUP_GUIDE.md).
2. Make a disposable local/staging database from the intended baseline. Capture a backup and read-only schema, grants, policies, functions, triggers, and migration history.
3. Compare every ordered migration and prerequisite against that snapshot. Resolve schema or version drift before running any migration; do not skip older versions, reorder, or mark files applied by hand.
4. Apply to the disposable database only, then verify migrations and run role-isolation tests for teacher, parent, student practice, and anonymous callers. Do not disable RLS to get a migration through.
5. Set frontend `.env.local` from `.env.example` using only the Supabase URL and publishable/anon key. These `VITE_` values are public to browsers. Keep service-role and provider keys on the server.
6. Run `npm test -- --maxWorkers=1`, `npm run build`, and the manual flow checklist in [BLOOMPATH_DEMO_GUIDE.md](./BLOOMPATH_DEMO_GUIDE.md).

## New migration review points

`20261215000000_teacher_supervised_student_entry_and_buddy.sql` replaces `start_student_practice(uuid)` with a check for an approved teacher who manages the active student. It revokes browser-role execution of the legacy classroom-roster, secret-picture login, code rotation/status, and secret-object RPCs. It retains old database data and adds RLS-enabled quota tables inaccessible directly to browser roles. `consume_bloom_buddy_quota` validates the student practice token and counts at most 20 requests per token/hour and 60 per student/UTC day. Review function grants and behavior in staging before use.

No live database actions were performed for this delivery. See [supabase/README.md](./supabase/README.md) for its existing detailed migration inventory, read-only inspection queries, bootstrap notes, and rollback cautions.
