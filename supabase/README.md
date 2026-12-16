# BloomPath Supabase setup

The application code and migrations are prepared for the existing Supabase project. Nothing in this repository has connected to, queried, or changed the live database. The migrations are **not executed**, and the Edge Function is **not deployed**.

See [`../BLOOMPATH_DATABASE_SETUP.md`](../BLOOMPATH_DATABASE_SETUP.md) for the concise setup sequence and [`../BLOOMPATH_AI_HANDOVER.md`](../BLOOMPATH_AI_HANDOVER.md) for Bloom Buddy's deployment gate and child-privacy requirements.

## What is in this integration

- Parent/guardian and teacher adult registration, email/password sign-in, session persistence, password reset, and logout.
- Self-service teacher classroom access; teachers do not need an administrator approval code or a separate teacher application.
- A six-desk teacher classroom, student profiles, soft archive and permanent deletion, preserved per-student relationship records, and role-specific progress dashboards.
- Teacher-created parent accounts through the `create-parent-account` Edge Function. It creates a confirmed parent Auth account without sending email and links it only to an active student owned by the signed-in approved teacher.
- Legacy hashed invitation tables and RPC functions remain in the database migrations to preserve existing records. The current frontend no longer creates, redeems, or revokes invitation codes; parent-link onboarding is deferred to a later phase.
- A scoped, four-hour student practice capability for linked adults. Parents otherwise have read-only access to active profiles and to historical profiles, progress, activity results, reviews, and messages after a student is archived.
- Teacher reviews, observations, and feedback that are readable by linked parents and writable only by the owning approved teacher.
- Persistent parent-teacher conversations and student-scoped unread notifications.
- Secure owner-initiated ownership transfer and an administrator recovery RPC, both recorded in an audit table.
- Activity progress RPC validation and approximate activity-session tracking.
- Authorized Parent and approved Teacher dashboards can read aggregate total and per-activity learning-time summaries through a restricted RPC.
- Account deletion through an Edge Function. It requires password reauthentication and refuses deletion while any owned student remains; student records must first be transferred.
- Teacher-supervised student entry on the signed-in teacher's device. A learner chooses a roster name and character; the server issues a restricted practice capability, then the browser signs the teacher out locally. The choice is a convenience handoff, not strong identity verification. The newest migration revokes the old public classroom-roster and secret-picture login RPCs without deleting legacy credentials.
- A Bloom Buddy Edge Function that validates the active student practice capability, checks input/output moderation, and uses a per-session/hour and per-student/day quota. It stores no conversation text. OpenAI stays server-side; deployment is gated on an API key and confirmed zero-data-retention account configuration.

The database schema provided for implementation was a summary, not a fresh schema export. It did not include the exact 18 RLS policy definitions, complete helper function bodies, or the event-trigger registration for `rls_auto_enable()`. Migration 002 therefore replaces **all current policies on only the five named tables** with the explicit policy set in that file. Review this replacement against the live project in a staging copy before production use. The migration conditionally revokes direct execution of the known zero-argument `public.rls_auto_enable()` from `PUBLIC`, `anon`, and `authenticated` if it exists; it does not change its body or event-trigger registration. Confirm that registration still works in staging.

## Before applying migrations

1. Make a database backup and use a staging copy of the existing Supabase project first.
2. Compare the five table definitions to the schema summary in this conversation. Migration 001 stops if expected columns are absent and stops if a `profiles.id` has no matching `auth.users.id`.
3. Inspect the project's existing policies, effective grants, functions, and event triggers with the read-only queries below. Preserve the output with the deployment record.
4. Review the policy replacement and foreign-key delete actions. Migration 001 normalizes the documented adult foreign keys and sets `students.owner_id` to `ON DELETE RESTRICT`; this prevents an Auth account-deletion cascade from deleting owned students. It does not delete or rewrite existing student, profile, or progress rows, and adding the constraint will fail closed if existing ownership rows are orphaned.
5. These migration versions run from April through December 2026. Compare the complete ordered set with the existing project's migration history before applying; do not apply anything to the live database without explicit approval. If the live history contains later versions, assign each unapplied migration a unique timestamp after that version while preserving dependency order. Do not apply older or duplicate versions through the CLI. The live migration history was not inspected. The repository sequence is the previously listed migration chain through `20261210010000_repair_demo_teacher_role_and_auth_trigger.sql`, followed by `20261215000000_teacher_supervised_student_entry_and_buddy.sql`. Review each migration and its prerequisites in a local or staging database first. The account-role migration records the Auth role on the RLS-protected profile, backfills existing teachers from saved account roles or application records, and removes the obsolete client enrollment RPC. Accounts with no saved Auth role, teacher application, or teacher assignment remain unclassified; have an administrator resolve those by Auth user ID rather than assuming they are parents. The new migration does not delete student, parent-link, review, invitation, or ownership-transfer records; it changes the student practice-launch authorization and revokes the retired public login RPC grants.
6. If any migration errors, its explicit transaction should roll back that migration. Diagnose the mismatch; do not remove constraints or disable RLS to force it through.

The project-specific follow-up migration
`20261210010000_repair_demo_teacher_role_and_auth_trigger.sql` is after the
daily-limit migration in the local chain. It checks the supplied demo teacher
UID, matching confirmed email, existing profile, and existing
`teacher_applications` table before setting that one profile to `teacher` and
its access record to `approved`. It also installs the role-aware Auth trigger.
It does not create an Auth user or alter student, parent-link, or progress
records. Do not apply it until the schema prerequisites and target identity
have been reviewed in the intended environment.

### Effects worth reviewing

- Existing Auth users without a `profiles` row receive a minimal profile based on the Auth metadata/email. Existing profiles are left intact.
- Existing progress receives nullable `total` and `turns` columns; old values remain unchanged.
- Existing invitations receive `access_role = 'parent'`, but no recipient email can be inferred. Old invitations without a recipient email cannot be redeemed by the new RPC; issue replacements rather than weakening recipient checks.
- Existing student rows receive `is_active = true`.
- Existing policies on `profiles`, `students`, `student_access`, `progress`, and `invite_codes` are replaced. No other tables' policies are dropped.
- An invitation hash unique index will fail and roll back if existing hashes are duplicated.
- New tables are created without `IF NOT EXISTS` intentionally. A name collision fails and rolls back the migration; inspect and reconcile any pre-existing objects rather than masking schema drift.
- Archiving retains progress; the role migration also adds an atomic teacher-authorized permanent delete that removes the student's progress, activity sessions, reviews, invitations, access assignments, and practice sessions.
- Ownership transfer preserves parent assignments and revokes existing teacher assignments, active practice/learning sessions, and pending invitations/transfers.
- The forward-only teacher hardening migration makes teacher visibility and management owner-only, keeps parent read links intact (including archived history), enforces the six-active-student limit on inserts/restores/transfers, assigns a free desk when ownership changes, and creates a legacy student credential and difficulty atomically. The newest migration disables the public login flow that used that credential; the stored value remains for compatibility and is not used by the new supervised entry. Existing teacher-assignment rows and invitation data are not deleted.
- The new atomic five-argument `create_student_at_desk` RPC is the only student-creation RPC granted to browser-authenticated users; older non-atomic creation RPCs are retained but no longer executable by `authenticated`.
- The new parent-link RPC is executable only by `service_role`; it locks and rechecks the active student's owner before inserting a parent relationship.
- `20261210000000_teacher_controlled_daily_time_limit.sql` adds an optional per-student limit (5–240 minutes); `NULL` means unlimited, so existing and new students are unchanged unless a teacher sets a value. The owning teacher can change the setting through a checked RPC. Session and progress-write triggers enforce the limit in the database, and a valid practice capability is required for student-side budget reads. Usage is an approximation based on learning-session heartbeats, overlapping sessions are counted once, and the daily reset is midnight UTC. This migration is source-reviewed only and has not run against local or production Supabase.
- `20261215000000_teacher_supervised_student_entry_and_buddy.sql` restricts `start_student_practice(uuid)` to approved teachers managing the active student, revokes `lookup_classroom_roster(text)` and `login_student_with_secret(text, uuid, text)` from browser roles, and adds private quota tables for the optional AI helper. Bloom Buddy requests are capped at 20 per practice token per hour and 60 per student per UTC day. The tables contain hashes/counts only, not chat messages. This migration has not been applied or exercised against PostgreSQL.
- Parent links remain read-only and student-scoped. The proposed teacher-hardening migration grants teacher access only to the student owner and allows a linked parent to read an archived student's history; archived students cannot start practice or receive new messages. It does not delete parent links or rewrite review/progress records. Transfers assign a free desk in the receiving classroom without changing student history.

## Bootstrap the first administrator

After at least one adult has registered and confirmed their email, use a trusted project-owner SQL Editor session. First identify and verify the intended adult's Auth UUID:

```sql
select id, email, email_confirmed_at
from auth.users
where lower(email) = lower('ADMIN_EMAIL')
  and email_confirmed_at is not null;
```

After confirming the returned UUID and email out-of-band, replace the UUID below with that exact value and run this guarded insert in the same trusted SQL Editor session:

```sql
do $bootstrap$
declare
  v_admin_id uuid := 'REPLACE_WITH_VERIFIED_AUTH_UUID'::uuid;
begin
  if not exists (
    select 1
    from auth.users
    where id = v_admin_id
      and email_confirmed_at is not null
  ) then
    raise exception 'The selected administrator must be an existing, email-confirmed Auth user.';
  end if;

  insert into public.platform_admins (user_id)
  values (v_admin_id)
  on conflict (user_id) do nothing;
end
$bootstrap$;
```

Verify the intended UUID is present in `public.platform_admins` using the same trusted SQL Editor session. There is deliberately no public RPC, browser metadata, signup option, or `authenticated` table grant for promoting an administrator. Never run this bootstrap using an untrusted SQL session.

## Frontend configuration

Copy `.env.example` to `.env.local` in the project root. In your existing Supabase project, open **Project Settings → API** and copy the **Project URL** and the **publishable key** (or legacy anon/public key) into these two entries:

```dotenv
VITE_SUPABASE_URL=https://YOUR_EXISTING_PROJECT.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_OR_ANON_KEY
```

Both `VITE_` values are shipped to browsers. Never put a service-role key, secret key, password, or database connection string in a `VITE_` variable. Restart Vite after changing environment values. If you cannot access the existing project's API settings, ask its project owner for only the URL and publishable/anon key; do not create a replacement project.

For local Supabase development, BloomPath permits plain HTTP only for the loopback URLs `localhost`, `127.0.0.1`, and `[::1]`. Hosted Supabase URLs must use HTTPS.

For local Supabase development, `config.toml` disables email confirmation so demo teachers can sign in immediately. This setting only applies when running the Supabase local stack; it does not change a hosted project's Auth settings. For a hosted demo, configure email confirmation according to the project's trust and abuse requirements.

- Enable email/password sign-in.
- Set the minimum password length to at least 10 characters.
- Configure the site's production URL and the exact local/production redirect URLs ending in `/pages/login.html`.
- Configure a working SMTP provider and review rate limits and abuse protection before public registration.
- Test sign-up, password-reset, existing parent-link access, logout, and refresh behavior with dedicated test accounts.

The browser password-reset flow redirects to the current site origin at `/pages/login.html`; Auth redirect allow-lists must include that URL.

## Deploy teacher-created parent accounts

Apply `20261209010000_secure_teacher_parent_link.sql` only after confirming the preceding teacher-hardening migration is in the target database. Then deploy `supabase/functions/create-parent-account` as an Edge Function with JWT verification enabled. Configure server-side secrets `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `APP_ORIGIN` (the exact browser origin). The service-role key must remain an Edge Function secret and must never be added to a Vite variable. The function verifies the signed-in approved teacher and active student ownership, confirms the new Auth email without sending mail, and uses the service-only database RPC to link the parent. It refuses to overwrite an existing Auth account's password.

## Configure Bloom Buddy AI

The `bloom-buddy` Edge Function uses the OpenAI Responses API. It is configured with JWT verification off because student sessions use a short-lived practice capability instead of a Supabase adult JWT. The function checks that capability with the database before enforcing the stored quota and contacting OpenAI. Keep the capability and the provider key out of logs and URLs.

Configure these values as **Edge Function secrets**, never as `VITE_*` browser variables:

- `OPENAI_API_KEY`: an OpenAI API project key.
- `OPENAI_MODEL`: optional; defaults to `gpt-6.3-astra`.
- `OPENAI_ZERO_DATA_RETENTION_CONFIRMED`: set to `true` only after the OpenAI organization has confirmed and enabled Zero Data Retention for this API use. The function stays unavailable otherwise.
- `APP_ORIGIN`: the exact deployed web origin, also used by the existing account functions.

The assistant sends only the last few short chat turns and the activity ID. It does not send the learner's profile name, save chat text to Supabase, or ask the Responses API to store the response. It blocks common contact/address patterns, moderates input and output, and limits requests to 20 per student practice session per hour and 60 per student per UTC day. These controls are safeguards, not a guarantee that a model will always answer appropriately. Show the teacher the AI disclosure and keep adult supervision and a clear help path available. OpenAI's [under-18 guidance](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance) requires additional safeguards and says not to process personal data from children under 13 or the applicable age of digital consent without Zero Data Retention. Its [Responses API quickstart](https://developers.openai.com/api/docs/quickstart) documents server-side API-key use.

The function is prepared but not deployed or live-tested. No OpenAI key or zero-retention confirmation was present in this workspace; do not set the confirmation flag until the account setting is actually enabled and verified.

## Test the teacher, student, and parent flow locally

1. Follow `BLOOMPATH_LOCAL_SETUP_GUIDE.md` for Windows prerequisites and the fresh-database blocker. The migration chain assumes the five base tables already exist; the repository does not contain a verified bootstrap definition for them. Do not invent a baseline or run a reset until a schema-matched, disposable local baseline is available. Apply the ordered local migrations through `20261215000000_teacher_supervised_student_entry_and_buddy.sql` only after that prerequisite is resolved.
2. Set `.env.local` to the local Supabase URL and publishable/anon key, then run `npm run dev`.
3. Register at `pages/login.html?role=teacher`. The local Auth config disables email confirmation; sign in and open the classroom.
4. Add six learners one at a time, selecting a character and starting difficulty. Open a learner's desk, check progress, edit their profile/difficulty, and save a teacher review. The sixth desk should fill and further add actions should be disabled; verify a seventh RPC call is rejected.
5. From the teacher-signed-in device, open Student login. Select a learner name, then any character, and enter the classroom. Confirm the teacher signs out locally and the student session can only use practice-capability features. Verify a parent account cannot call `start_student_practice`.
6. Verify strict ownership with two teacher accounts: each should see and manage only students they own. Also confirm existing parent links still show only linked child data.
7. For an existing linked parent account, verify an archived child's historical progress, stars, reviews, and messages remain readable, while practice and new messages are unavailable. For an active linked student, send a message from **Message Teacher** and verify replies, reviews, progress, and notifications persist after logout. Parent-link creation through the old invitation UI is no longer available.
8. After applying the parent-link migration and deploying `create-parent-account`, create a parent account from an active owned student's profile. Sign out, log in at `pages/login.html?role=parent` with the supplied email/password, and verify only that linked child's progress is visible.
9. Set one student's daily learning-time limit to 5 minutes. Verify activity access is available beforehand, the activity stops at the limit, no later attempt earns a star that day, refreshing does not restore the time, and the budget resets at midnight UTC (or use a disposable local-only database clock fixture).
10. Configure the OpenAI secrets only after Zero Data Retention is enabled. Deploy `bloom-buddy` with its configured JWT mode, ask a real question during a student activity, and record the actual provider response and moderation behavior. Never claim this step passed based on unit tests alone.

The JavaScript tests mock Supabase requests; this local role-isolation flow is the necessary backend check. Do not point these steps at the live project or apply the migration there.

## Deploy account deletion

The `delete-account` Edge Function verifies the caller's access token, requires the existing database ownership constraint to reject deletion while any owned student exists, then deletes only the authenticated Auth user through Supabase Admin Auth. Foreign-key actions in migration 001 preserve student data and clean adult-owned relationship rows. Do not call `auth.admin.deleteUser` from browser code.

Set these Edge Function secrets in the existing project:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (server-side secret only)
- `APP_ORIGIN` (one exact browser origin, for example `https://bloompath.example`)

Link the Supabase CLI to the existing project, review the target project reference, then deploy `delete-account`. `supabase/config.toml` requires JWT verification. Do not include the service-role secret in source control or frontend environment files.

## Permission model

PostgreSQL grants apply to the shared `authenticated` role; they do not distinguish owners, teachers, and parents. Migration 002 grants only the table operations needed for read access and relies on RLS for per-row visibility. Direct writes to students, access assignments, invitations, and progress are revoked. Those operations use narrowly-scoped `SECURITY DEFINER` functions with fixed `search_path` and authorization checks.

| Table | `anon` direct access | `authenticated` table-level access | Row restriction / write path |
|---|---|---|---|
| `profiles` | None | SELECT; UPDATE only `full_name` | Own profile only; profile creation is Auth-triggered |
| `students` | None | SELECT | Linked adults; create/edit/archive/delete through teacher-authorized RPCs |
| `student_access` | None | SELECT | Parent's own links, including archived students, or owner-visible links; changes only through legacy invitation/removal RPCs |
| `progress` | None | SELECT | Linked adults may read; teachers or a valid active student practice capability may write through validated RPC |
| `invite_codes` | None | None | Hashes are inaccessible directly; create/redeem/revoke through RPC |
| `student_reviews` | None | SELECT only | Linked parents may read (including archived history); the owning approved teacher may create immutable reviews through RPC |
| New private tables | None | No direct writes; narrowly scoped SELECT where needed | RLS and RPC functions |

`TRUNCATE` is revoked along with all other direct privileges from `anon` and `authenticated`. Service-role access remains server-side and must never be exposed to the browser. The role migration's `get_student_learning_time_summary` RPC checks `can_view_student` before returning totals and per-activity durations.

## Read-only verification queries

Run these **after** applying migrations in staging, then again before production cutover.

```sql
select tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('profiles', 'students', 'student_access', 'progress', 'invite_codes')
order by tablename, policyname;
```

```sql
select table_name,
       has_table_privilege('anon', format('public.%I', table_name), 'SELECT') as anon_select,
       has_table_privilege('anon', format('public.%I', table_name), 'INSERT') as anon_insert,
       has_table_privilege('anon', format('public.%I', table_name), 'UPDATE') as anon_update,
       has_table_privilege('anon', format('public.%I', table_name), 'DELETE') as anon_delete,
       has_table_privilege('anon', format('public.%I', table_name), 'TRUNCATE') as anon_truncate,
       has_table_privilege('authenticated', format('public.%I', table_name), 'TRUNCATE') as auth_truncate
from (values ('profiles'), ('students'), ('student_access'), ('progress'), ('invite_codes')) t(table_name)
order by table_name;
```

```sql
select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       p.prosecdef as security_definer, p.proconfig as function_settings,
       pg_get_userbyid(p.proowner) as function_owner,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'auth')
  and p.proname in (
    'is_student_owner', 'has_student_access', 'can_manage_student',
    'rls_auto_enable', 'redeem_invitation', 'create_invitation',
    'save_progress', 'admin_recover_student'
  )
order by n.nspname, p.proname;
```

```sql
select e.evtname, e.evtevent, e.evtenabled,
       n.nspname as function_schema, p.proname, p.prorettype::regtype as return_type,
       pg_get_userbyid(p.proowner) as function_owner, p.prosecdef, p.proconfig
from pg_event_trigger e
join pg_proc p on p.oid = e.evtfoid
join pg_namespace n on n.oid = p.pronamespace
where p.proname = 'rls_auto_enable';
```

The last query is required before deciding whether to alter `rls_auto_enable()` grants. Its `event_trigger` return type is not an ordinary callable RPC; do not infer invocability from its `EXECUTE` ACL alone.

## Verification limitations and data integrity

- The JavaScript tests mock Supabase calls. They verify client-side validation/routing but do not prove RLS, RPC behavior, Auth configuration, Edge Function deployment, or live database compatibility.
- Accessibility settings and legacy local profile/progress utilities use browser storage. The current student flow uses session-scoped cloud student state and a server-issued practice capability; answer verification and cloud progress are server-side RPC operations.
- Migration contract tests inspect the SQL text only. Approved-teacher, parent-isolation, pending-teacher, deletion-cascade, and student-session behavior still needs role-isolation testing against a staging Supabase project before claiming backend enforcement is verified.
- Do not report the database as verified until migration application and role-isolation tests succeed in staging.
- The public `data/activities.json` catalog contains presentation data, not answer keys. The `activity_answer_keys` table and grading RPCs are defined in the latest content migration; only a staging/live role-isolation test can verify that the deployed database applies those protections correctly.
- Screen-time is an estimate based on page activity and a server heartbeat. Interrupted sessions are capped two minutes after the last heartbeat; this cannot establish precise attention or foreground time.

## Rollback and recovery

Both SQL migrations run in transactions. An error before commit should roll back that migration. After a successful migration, do not drop new columns/tables or restore old policies blindly: existing application requests may already depend on the new RPC contract. Prefer a reviewed forward migration. A full restore is appropriate only from a verified backup and an explicitly approved recovery window.

The migrations have not been executed. No automatic rollback script is supplied because dropping the new structures could discard progress, invitation/audit history, or ownership/session data created after deployment.
