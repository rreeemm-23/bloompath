# BloomPath staging database investigation

Date: 2026-12-16  
Scope: staging only; read-only investigation. No migrations or database records were changed.

## Executive status

Staging app configuration is valid and points to a project reference different from the existing production configuration. Vite is running in staging mode. The staging Auth health endpoint returned HTTP 200.

The five core REST routes (`profiles`, `students`, `student_access`, `progress`, and `invite_codes`) each returned HTTP 404 with PostgREST code `PGRST205` on zero-row GET requests. This proves that the relations are not in the exposed PostgREST schema cache. It does not distinguish physically absent tables from an unexposed or stale `public` schema.

Physical catalog inspection and remote migration-history comparison are **blocked**. The Supabase CLI v3.5.0 was fetched with `npx`, but the read-only `whoami` check exited with a network failure. No `SUPABASE_ACCESS_TOKEN` process variable or standard CLI access-token file was present. The publishable key is not sufficient for catalog or migration-history access. No SQL catalog query, migration list, sign-in, or database mutation has been performed.

## Staging identity and requests performed

- The staging project reference was read from `.env.staging.local` and compared in memory with `.env.local` and the existing local Supabase link. It differs from production; no reference or key is included in this report.
- `GET /auth/v1/health` with the staging publishable key returned HTTP 200.
- `GET /rest/v1/` returned 401. Supabase documents that its OpenAPI root requires a secret key; this is expected for a publishable key and is not evidence of an invalid staging URL or key. [Supabase API key documentation](https://supabase.com/docs/guides/getting-started/api-keys)
- Five GET requests used `limit=0`, requested no rows, and each returned `404 PGRST205`.
- No API write, SQL mutation, account creation, migration, reset, or production request was made.

## Current schema and migration state

### What is known

The earliest local migration is `20260404000000_bloompath_schema.sql`. Its preflight requires these tables and columns to exist before it can continue:

| Table | Required columns checked by the migration |
|---|---|
| `profiles` | `id`, `full_name`, `created_at` |
| `students` | `id`, `owner_id`, `name`, `avatar` |
| `student_access` | `id`, `adult_id`, `student_id`, `access_role` |
| `progress` | `id`, `student_id`, `activity_id`, `category`, `score`, `attempts`, `completed_at` |
| `invite_codes` | `id`, `student_id`, `created_by`, `code_hash`, `expires_at`, `redeemed_by`, `redeemed_at` |

That migration is additive; it does not create those five core tables. It creates other BloomPath objects, adds columns/constraints, checks existing profile/Auth consistency, and inserts profiles for Auth users after the required `profiles` table already exists. Across all 17 local migration files, no `CREATE TABLE` statement creates any of the five core tables.

The local `supabase/config.toml` has no `[api]` schema override. The staging project's effective API schema configuration was not inspectable through the publishable key, so this local config does not establish whether staging exposes `public`.

### What remains unknown

- Whether the five tables physically exist in staging.
- The staging table column types, defaults, constraints, foreign keys, grants, RLS policies, and exposed schemas.
- Whether `supabase_migrations.schema_migrations` exists and which versions staging records as applied.
- Whether there are additional remote migrations absent from the local repository.

Accordingly, a remote migration-history comparison cannot yet identify exact remote versions to apply, skip, or reconcile. The local ordered versions are:

```text
20260404000000
20260404000001
20261125000000
20261125120000
20261125133000
20261127000000
20261129000000
20261202000000
20261203000000
20261203010000
20261204000000
20261204010000
20261209000000
20261209010000
20261210000000
20261210010000
20261215000000
```

## Why the table requests returned `PGRST205`

`PGRST205` means PostgREST could not find the requested relation in its schema cache for the exposed schema. There are two main explanations to distinguish with a SQL catalog query:

1. The relation is physically absent. This is consistent with a fresh staging project and the repository's missing baseline migration.
2. The relation exists, but `public` is not exposed to PostgREST or the schema cache has not been refreshed.

The current HTTP evidence cannot distinguish these. It would be unsafe to create tables based only on the REST response because that could create duplicates if the relations exist outside the exposed API schema.

PostgREST defines `PGRST205` as a 404 when the requested table is not found, and documents that its API uses cached database metadata. The cache can be stale, but this staging check does not establish that a reload will help; the physical catalog and exposed-schema settings must be checked first. [PostgREST error reference](https://docs.postgrest.org/en/v16/references/errors.html), [PostgREST schema cache](https://docs.postgrest.org/en/stable/references/schema_cache.html).

## Teacher login and profile repair logic

The teacher sign-in path calls Supabase Auth password sign-in, then queries `profiles(id, full_name, account_role, created_at)` for the authenticated UID. It redirects to `dashboard.html?role=teacher` only when `account_role` is `teacher`. A failed profile read or missing/invalid role stops the redirect and displays an account-role migration message. No staging credentials were used to attempt teacher login.

Profile creation and repair behavior in the local migrations:

- `20260404000000_bloompath_schema.sql` inserts a profile for every existing `auth.users` row using `ON CONFLICT (id) DO NOTHING`. This would fill a missing profile only after the baseline has created `public.profiles` and the migration's preflight succeeds.
- `20261204010000_persist_account_roles.sql` adds/backfills `account_role` for existing profile rows and defines an Auth trigger that upserts a profile for future Auth users. It does not create a missing profile during its backfill.
- `20261210010000_repair_demo_teacher_role_and_auth_trigger.sql` verifies the target confirmed Auth identity, then explicitly raises if its profile row is missing. That exception occurs before the migration updates the role, approves the teacher application, or installs the trigger. Its transaction therefore stops instead of repairing a missing row.

The actual teacher Auth row/profile state was not queried. No duplicate Auth account was created.

## Proposed repair plan

1. Establish CLI authentication in this same Windows user environment, or use the staging Supabase SQL Editor for the read-only queries below. Do not send the token or database password in chat.
2. Query `to_regclass` for the five core relations, then inspect their columns, constraints, foreign keys, RLS, and grants. This determines whether the root cause is physical absence or API exposure/cache configuration.
3. Read the remote migration history and compare it to the 17 local versions. Reconcile any remote-only or partially applied history before planning migrations.
4. If all five core tables are physically absent, prepare a guarded baseline migration before `20260404000000`. Build column types, nullability, defaults, keys, and relationships from the verified staging schema contract and application SQL. The baseline must fail if any of these relations already exists; do not use `IF NOT EXISTS` to hide partial schema drift.
5. If the tables exist but `public` is not exposed, fix the staging API schema configuration/cache instead of creating tables. If tables exist with mismatched columns, prepare a narrowly scoped additive migration after reviewing the actual differences.
6. Confirm the existing teacher Auth identity and whether its profile exists using a read-only boolean query. If the profile is missing and the table exists, prepare a guarded `INSERT ... SELECT` from the exact confirmed Auth row with `ON CONFLICT (id) DO NOTHING`, before the teacher-role repair migration. This preserves any existing profile and creates no Auth user. Do not change the historical repair migration until migration history establishes whether it has already been applied; prefer a forward-only repair when needed.
7. Present the verified schema, migration diff, and proposed SQL for review. Apply nothing until explicit approval.

No baseline DDL is included yet because the physical schema and migration history are not available. Writing it now would require guessing types and constraints and could create duplicate tables.

## Read-only catalog queries for staging

These queries return schema metadata and booleans, not student or parent rows. Run in the staging SQL Editor only if CLI catalog access remains unavailable.

```sql
select to_regclass('public.profiles') as profiles,
       to_regclass('public.students') as students,
       to_regclass('public.student_access') as student_access,
       to_regclass('public.progress') as progress,
       to_regclass('public.invite_codes') as invite_codes,
       to_regclass('supabase_migrations.schema_migrations') as migration_history;
```

```sql
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name in ('profiles', 'students', 'student_access', 'progress', 'invite_codes')
order by table_name, ordinal_position;
```

```sql
select c.relname as table_name,
       con.conname as constraint_name,
       con.contype as constraint_type,
       pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'students', 'student_access', 'progress', 'invite_codes')
order by c.relname, con.conname;
```

If the migration history relation exists, read it separately:

```sql
select version, name
from supabase_migrations.schema_migrations
order by version;
```

The existing [database setup guide](./BLOOMPATH_DATABASE_SETUP.md) contains read-only RLS, grants, functions, and trigger queries. Do not run any DDL during this investigation.

## Phase 1 core teacher–student workflow diagnosis

This section records repository-level findings requested on 2026-12-16. It does not claim that the corresponding migration versions are present in the staging database; remote migration history and physical schema remain unavailable until the read-only catalog inspection succeeds.

### Teacher login

- The teacher login form labels the account field `Username (email)` and uses `type=email`. `js/auth.js` signs in with Supabase Auth `signInWithPassword({ email, password })`; a non-email username cannot work through the current flow.
- After Auth succeeds, the page reads exactly one `profiles` row for the Auth UID and requires `account_role` to be `teacher` before redirecting to `dashboard.html?role=teacher`. Missing table, missing row, unreadable row, or parent/null role each stops dashboard entry.
- The actual staging teacher identity, password validity, profile row, `account_role`, and teacher approval row have not been queried, and no login was attempted. Therefore the exact live failure cannot yet be attributed to one of these conditions.
- Repository-proven migration defect: `20261210010000_repair_demo_teacher_role_and_auth_trigger.sql` explicitly aborts if the specified existing teacher Auth identity lacks a matching profile. That guard precedes role repair, approval, and trigger replacement, so this migration cannot repair a missing profile and rolls back its later work. Separately, `20261204010000_persist_account_roles.sql` backfills only rows already in `profiles`; it does not create missing rows.

### Student creation and login

- The teacher dashboard calls `create_student_at_desk`. The current client supplies the literal legacy secret object `apple`; it does not create or return a per-student username/password. The migration implementation creates a `students` row owned by `auth.uid()`, checks approved-teacher status, classroom capacity and desk uniqueness, and stores a salted `crypt` hash of that fixed secret in `student_credentials`.
- The current student login page is teacher-supervised: a teacher signs in on the same device, then the learner chooses a roster name and avatar. It has no student username/password form and does not support email registration for students.
- Before the final migration, the repository had `lookup_classroom_roster(text)` and `login_student_with_secret(text, uuid, text)`. The latter expected a classroom code, student UUID, and picture secret; it rate-limited failed attempts, closed any previous active practice session for that student under an advisory lock, and issued a four-hour practice token. This is not an independent username/password credential flow.
- `20261215000000_teacher_supervised_student_entry_and_buddy.sql` revokes execution of both legacy student RPCs from `public`, `anon`, and `authenticated`. It leaves only teacher-authorized `start_student_practice(uuid)`. This makes the shipped source/migration contract explicitly supervised and incompatible with the requested independent student login.

### Activities, saved results, and stars

- The client fetches questions, checks answers, and submits results to server RPCs using a practice token. `submit_activity_attempt` grades against server-side `activity_answer_keys`, inserts an attempt into `progress`, and returns the saved completion result. The client reads saved progress through `get_student_practice_progress`; dashboard code derives completed activity IDs and stars from saved rows.
- This persistence design depends on the core `progress` table and on the security/capacity migration objects (`activity_catalog`, `activity_answer_keys`, `activity_question_attempts`, `student_practice_sessions`, and supporting RPCs). Since `progress` returned `PGRST205`, none of this workflow has been verified against staging. The RPC contract is source-reviewed only.
- Existing single-active-session behavior is server-side in the legacy login and teacher-launch RPCs: advisory locking and ending previous active sessions before inserting a new practice token. Reintroducing learner credentials should preserve this mechanism so a new login invalidates the previous token. Browser `sessionStorage` alone is not sufficient enforcement.

### Minimum proposed repair sequence (staging only; nothing applied)

1. **Finish read-only staging inventory.** Establish CLI/SQL Editor access in the same user context and query table existence, columns, keys, checks, foreign keys, triggers, function definitions/ACLs, RLS policies/grants, exposed API schemas, and `supabase_migrations.schema_migrations`. Compare every remote version to the 17 local files listed above. The `PGRST205` response alone does not justify table creation.
2. **Resolve baseline only if catalog proves it is missing.** Add a guarded baseline before `20260404000000_bloompath_schema.sql` for the five core tables and all contractually required columns/keys/FKs. The local migration chain has no `CREATE TABLE` for those five relations and the first migration asserts they already exist. The actual baseline SQL cannot safely be finalized until staging catalog results and the intended original schema contract are available. If tables exist but are not exposed, correct staging API schema exposure/cache instead; do not create duplicates. If only columns or policies differ, draft the narrow additive repair for the observed difference.
3. **Repair the confirmed teacher identity without duplicating accounts.** First verify the existing Auth UID/email and confirmation state read-only. If that exact identity has no profile and `profiles` exists, insert one profile with the Auth UID and safe display name using `ON CONFLICT (id) DO NOTHING`; then set `account_role='teacher'` and ensure its teacher approval row, subject to verified role constraints. Make the Auth trigger role-aware and make its profile upsert work for future users. Change the historical `20261210010000` only if remote history proves it unapplied; otherwise use a forward-only migration. Preserve all existing account and student rows.
4. **Add independent student classroom credentials.** Extend the current atomic teacher-only student creation RPC to generate a unique, non-email classroom username and one-time initial password (or teacher-set password), return the credentials only on creation/reset, and store only a salted slow hash server-side in a private credential table/column. Remove the hard-coded `apple` secret from this path. Add an anonymous/authenticated login RPC that verifies username/password with per-account and per-source throttling, returns the existing scoped practice token/profile, and atomically revokes the prior live session for that student. Grant only the required RPCs; do not grant direct browser access to credential hashes or student tables.
5. **Connect the student UI and preserve verified activity calls.** Replace the supervised-only entry page with classroom username/password login while retaining sign-out/session cleanup. On success store the practice token in session storage, route to activities, and continue using `get_activity_questions`, `check_question_answer`, `submit_activity_attempt`, and `get_student_practice_progress`. Verify teacher dashboard reads saved `progress` for owned students. Do not change server grading to trust client scores.
6. **Apply and verify only after a reviewed plan is explicitly approved.** Run the reconciled baseline/forward migrations on staging only, then verify existing teacher login/dashboard, student credential creation/login, single-session revocation, activity completion/star persistence, and teacher-visible progress. No migration or database record has been modified in this investigation.

### Exact presently identifiable local migration dependencies

| Local migration | Phase 1 effect / prerequisite |
|---|---|
| `20260404000000_bloompath_schema.sql` | Requires the five core tables to exist; does not create them. Inserts missing profiles for Auth users only after that preflight succeeds. |
| `20260404000001_bloompath_security_and_rpc.sql` | Applies base security/RPC logic against the pre-existing core relations. |
| `20261125000000_teacher_management_and_student_sessions.sql` | Adds teacher/session and activity/progress RPC foundations; assumes the core relations. |
| `20261127000000_phase1_security_capacity_and_integrity.sql` | Explicitly preflights `students`, `student_access`, `progress`, and `student_practice_sessions`; adds credential hashes, activity answer data, session protections, and verified activity submission. |
| `20261204000000_self_service_teacher_classroom_capacity.sql` | Adds teacher capacity/desk creation using existing profiles and students. |
| `20261204010000_persist_account_roles.sql` | Adds/backfills roles only for existing profiles and installs a role-aware Auth profile trigger. |
| `20261209000000_teacher_ownership_and_atomic_student_creation.sql` | Adds ownership and classroom-code/picture-secret login/create RPCs, including the old independent-ish learner token flow. |
| `20261210010000_repair_demo_teacher_role_and_auth_trigger.sql` | Repairs a specific existing teacher role only if its profile already exists; aborts when it is missing. |
| `20261215000000_teacher_supervised_student_entry_and_buddy.sql` | Replaces student launch with teacher-only launch and revokes the legacy roster and picture-secret login RPCs. |

These are exact repository dependencies and behavior, not confirmation of staging's applied state. The exact remote migration mismatch, physical absence/exposure of tables, and live teacher failure reason remain blocked on read-only staging catalog/history access.
