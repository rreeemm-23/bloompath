# BloomPath staging handover

Checked: 2026-12-16. This is the status of the follow-up staging request; it does not repeat the previous code/test/build work.

Latest staging findings are recorded in [BLOOMPATH_STAGING_INVESTIGATION_REPORT.md](./BLOOMPATH_STAGING_INVESTIGATION_REPORT.md). CLI authentication must be verified before catalog and migration-history queries can run.

## Current environment and safety boundary

- `.env.local` contains only the browser Supabase URL and publishable key. Their values were not printed. The configured URL and the repository's Supabase CLI link metadata point to the same hosted project; the project cannot be identified as staging from these files. Do not use that target for migration or account changes until its owner confirms it is a disposable staging copy.
- No globally installed Supabase CLI, Docker command, `psql`, or WSL distribution is available here. Supabase CLI v3.5.0 has been fetched through `npx`; the project has no database dump or sanitized schema snapshot.
- No OpenAI key or Supabase service-role key is available in this process. Bloom Buddy cannot be live-tested here. Do not paste either key into chat or source files.
- Read-only staging HTTP checks confirmed Auth health responds with HTTP 200. The PostgREST OpenAPI root returned HTTP 401, which is expected for a publishable key because that root accepts secret keys only. Zero-row GET checks for all five core table routes returned `PGRST205` (not in the public API schema cache). This means they are absent from the exposed API schema; it does not distinguish physically missing tables from a project that does not expose `public`.
- No SQL catalog/history query, account change, migration, function deployment, or database mutation was performed in this follow-up. CLI `whoami` failed with a network error; no `SUPABASE_ACCESS_TOKEN` process variable or standard CLI access-token file was found, so CLI authentication remains unverified.

The safe app-client template is `.env.staging.example`. Copy it to the ignored `.env.staging.local`, fill only the staging Supabase URL and publishable key, and run `npm run dev -- --mode staging`. This does not configure database administration access or change the current Supabase CLI link.

## Baseline schema finding

`supabase/migrations/20260404000000_bloompath_schema.sql` is not a base-schema migration. It first requires these existing tables and columns:

- `profiles`: `id`, `full_name`, `created_at`
- `students`: `id`, `owner_id`, `name`, `avatar`
- `student_access`: `id`, `adult_id`, `student_id`, `access_role`
- `progress`: `id`, `student_id`, `activity_id`, `category`, `score`, `attempts`, `completed_at`
- `invite_codes`: `id`, `student_id`, `created_by`, `code_hash`, `expires_at`, `redeemed_by`, `redeemed_at`

It also assumes `auth.users`, `gen_random_uuid()`, and compatible existing foreign keys. It adds other tables and columns and may replace policies in the following migration. The repository does not contain the original schema summary referenced by `supabase/README.md`, so the five base table definitions, their constraints, and their current policies cannot be verified from source alone. I have not invented a baseline DDL. A baseline should be written against a sanitized schema export or an explicitly empty staging database, with a guard that refuses to run over existing tables.

## Teacher profile repair finding

The local migration `20261210010000_repair_demo_teacher_role_and_auth_trigger.sql` targets one confirmed teacher identity. It checks for the matching confirmed Auth user and currently raises an exception if that user's `public.profiles` row is missing; it does not itself create that row. The earlier `20260404000000` migration inserts a profile for each Auth user present when that migration runs, but this does not establish the current remote account/profile state. The Auth row and profile must be checked in staging before deciding whether a repair is needed. Any repair should insert only the missing profile, preserve an existing profile's name/data, and be guarded by the confirmed target Auth identity.

The teacher sign-in code calls Supabase Auth password sign-in, then reads `profiles(id, full_name, account_role, created_at)` for the signed-in UID. A profile read failure stops the redirect and displays the account-role migration message; a missing/invalid role also blocks entry. A successful `teacher` role routes to `dashboard.html?role=teacher`. These are source-code findings only; teacher sign-in has not been attempted against staging.

## Read-only staging preflight

Run these only in the confirmed staging project, through its SQL Editor. They return schema metadata and booleans, not student or parent records. Preserve the output securely for migration review.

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

```sql
-- Copy the intended UID and email locally from the project-specific repair
-- migration. Replace both placeholders before execution; this returns booleans only.
-- Run this account query only when the baseline and teacher-role migrations
-- have created the referenced tables; it is not an empty-database bootstrap.
select
  exists (
    select 1 from auth.users
    where id = '<CONFIRMED_TEACHER_UID>'::uuid
      and lower(email) = lower('<CONFIRMED_TEACHER_EMAIL>')
      and email_confirmed_at is not null
  ) as confirmed_auth_identity_matches,
  exists (
    select 1 from public.profiles
    where id = '<CONFIRMED_TEACHER_UID>'::uuid
  ) as profile_exists,
  exists (
    select 1 from public.teacher_applications
    where user_id = '<CONFIRMED_TEACHER_UID>'::uuid
      and status = 'approved'
  ) as teacher_role_is_approved;
```

Also run the read-only policy, grant, function, and trigger queries in [BLOOMPATH_DATABASE_SETUP.md](./BLOOMPATH_DATABASE_SETUP.md). Compare all existing migration-history versions against the local ordered files before applying anything.

## Resume sequence once staging is available

1. Confirm the target is a disposable staging clone, and confirm whether its migration history is empty or already contains versions from this repository.
2. Obtain a sanitized schema/constraint/policy export for the five base tables. Do not include row data, Auth emails, API keys, or database passwords in a shared report.
3. Build or adapt a baseline migration for the verified target shape. Keep an existing-database upgrade path separate from a fresh-database bootstrap; the bootstrap must stop if any core table already exists.
4. Reconcile the baseline and every ordered migration against staging history. Review the effects listed in `supabase/README.md`; apply only to staging.
5. Verify the target teacher's Auth/profile booleans. If the profile is absent, prepare and review a guarded insert for that one confirmed Auth UID before continuing. Do not create another Auth account.
6. Run disposable teacher/student/parent authentication and authorization cases, all activity completion/progress paths, review, message, and notification persistence. Record actual results in `BLOOMPATH_TEST_REPORT.md`.
7. Configure Bloom Buddy server secrets through the staging secret manager only after its privacy requirements are approved and Zero Data Retention is confirmed. Deploy and test the Edge Function in staging.
8. Complete `BLOOMPATH_DEMO_GUIDE.md` end to end using disposable data. Do not reuse staging credentials in screenshots or package files.

## Access needed to continue

Provide either a confirmed disposable staging Supabase project that can be configured locally without sharing secrets in chat, or a sanitized schema export plus the approved way to access a staging clone. For local staging, install Docker Desktop and WSL 2, then make the Supabase CLI available. If Bloom Buddy should be live-tested, configure its provider key in the staging Edge Function secret manager and verify the account-level privacy setting there.
