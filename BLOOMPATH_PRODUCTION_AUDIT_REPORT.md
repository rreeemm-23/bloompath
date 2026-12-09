# BloomPath production audit and migration reconciliation

## Executive summary

- The local source contains the 13 planned learning activities, teacher and
  student workflows, parent dashboards, persistent progress code, reviews, and
  a server-side teacher-created parent-account flow.
- Local verification passed: `npm test` (127 tests across 11 files) and
  `npm run build`. These do not test production Auth, RLS, RPCs, migrations, or
  Edge Function deployment.
- The workspace points to project `chriozmurbdwjgprguga`, but read-only
  production inspection was not possible: the Supabase CLI is available via
  `npx`, but `psql` is absent, there is no stored CLI login or
  `SUPABASE_ACCESS_TOKEN`, and `.env.local` contains only browser-side
  configuration. No production query, migration, or migration-history change
  was made.
- The reported production inventory and migration status are therefore treated
  as user-provided evidence, not independently verified. In particular, object
  names do not prove that definitions, grants, policies, or constraints match.
- **Do not run `db push`, apply migrations, or mark versions applied yet.** The
  local chain contains a broad policy replacement and a destructive answer-key
  reseed. A safe production sequence depends on a read-only schema/policy/data
  snapshot that is not available in this session.

## Feature review from local source

| Area | Local implementation | What remains unverified |
|---|---|---|
| Learning activities | `data/activities.json` defines 13 ordered activities across five learning areas. The shared templates cover choice, ordering, pairs, sequence memory, and typing. The activity catalog is also seeded in `supabase/migrations/20261127000000_phase1_security_capacity_and_integrity.sql`. | A production catalog/answer-key comparison and real play session. |
| Earned stars and progress | The client submits attempts to `submit_activity_attempt`; server-side SQL grades answers and records progress, with first-completion handling intended to avoid repeat stars. Teacher and parent views read student progress. | RPC deployment, production constraints/RLS, and persistence across real login sessions. |
| Teacher accounts/classrooms | Adult email/password Auth, self-service teacher onboarding, a six-desk UI, student creation/profile management, ownership-transfer UI, and teacher reviews are present. The final local migration adds owner-only access checks and database capacity enforcement. | Teacher signup/login and isolation across two real production accounts. |
| Student accounts/practice | Student sign-in uses classroom/student selection and a secret picture rather than independent registration. Practice uses a scoped session capability and server-checked answers. | Student login, single-session enforcement, and practice against the deployed database. |
| Parents | Parent login/dashboard and linked-child read paths exist. The Edge Function `supabase/functions/create-parent-account/index.ts` creates a confirmed Auth account server-side and links it through an RPC intended for `service_role` only. | The Edge Function is not confirmed deployed or configured; parent-only visibility and Auth behavior have not been tested live. |
| Reviews/messages | Teacher review creation and parent reads, parent-teacher messages, and notifications are represented in SQL and frontend code. Reviews are intended to be immutable after creation. | Production policies, grants, triggers, and cross-account isolation. |
| Invitation workflow | No invitation UI or frontend invitation RPC calls were found in `js/`, `pages/`, or `index.html`. The SQL chain deliberately retains `invite_codes` and invitation RPCs to preserve legacy data. | The old invitation RPCs remain granted to authenticated users in the migration history; removing the UI alone does not disable direct RPC calls. |
| Accessibility | Text/contrast/spacing/motion settings, keyboard support, and optional browser speech are present. | Original recorded voice clips and offline PWA support are not present, per the README. |

### Login and database compatibility

Local code supports teacher, student, and parent login paths, but “working as
intended” cannot be confirmed for production without a real Auth/RLS test.
Likewise, the frontend expects schema objects added by later migrations; the
provided production list only names five base tables and four functions. It
does not establish whether the later support tables, columns, policies, or RPCs
are already present.

Parents are intended to read only linked children, including historical data
after archive. The final local access policy keeps parent reads and does not
grant parent write access to student data or reviews. The local ownership
transfer implementation preserves parent links and allocates an open desk.
These are source-level conclusions only; production definitions were not
retrieved.

## Existing production objects versus local migrations

The local chain does **not** create the five named base tables
(`profiles`, `students`, `student_access`, `progress`, `invite_codes`).
`20260404000000_bloompath_schema.sql` assumes those tables already exist,
checks required columns, then adds selected columns/constraints/indexes and
backfills missing Auth profiles. It is not a base-table creation migration.

`20260404000001_bloompath_security_and_rpc.sql` creates or replaces the
`is_student_owner(uuid)`, `has_student_access(uuid)`, and
`can_manage_student(uuid)` helpers, along with additional RPCs and policies.
It does **not** create `rls_auto_enable()`: it conditionally revokes its
execution privileges if that function exists. The exact existing function
bodies, grants, and event-trigger registration remain unknown.

The user-provided remote status says all 14 local migration versions are
pending. Pending history means “not recorded as applied”; it does not prove the
corresponding database objects are absent or present. With only object names
available, **zero migrations are proven safe to baseline and zero migrations
are proven genuinely missing**.

| Version | Local purpose / relevant effects | Production conclusion |
|---|---|---|
| `20260404000000` | Extends the five pre-existing tables; profile backfill; adds constraints and foreign keys. | Base table names overlap, but required columns, constraints, orphan rows, and full effect are unverified. |
| `20260404000001` | Defines access helpers/RPCs and replaces policies on the five base tables; conditionally revokes `rls_auto_enable()` execution. | Three helper names overlap the supplied inventory; bodies, grants, and policy definitions are unverified. High-risk policy replacement. |
| `20261125000000` | Adds review/session/transfer support and teacher/student RPCs, including permanent student deletion. | Supporting objects and current data are unverified. |
| `20261125120000` | Replaces the learning-session end guard. | Function definition and grants are unverified. |
| `20261125133000` | Installs the Auth-user profile trigger. | Trigger/function presence and behavior are unverified. |
| `20261127000000` | Adds student credentials, classroom, activity catalog/grading/session tables and RPCs; updates sessions and transfer behavior. | Supporting objects and active sessions are unverified. |
| `20261129000000` | Hardens student-access checks and the related-access policy. | Exact existing policy and helper definitions are unverified. |
| `20261202000000` | Adds reviews/messages/notifications/content and grading functions; deletes and reseeds all activity answer keys. | Supporting objects and answer-key data are unverified. Destructive data risk. |
| `20261203000000` | Replaces practice-session validation. | Function body and grants are unverified. |
| `20261203010000` | Serializes legacy invitation/ownership changes; updates invitation and access records when called. | Existing RPC definitions/grants and legacy records are unverified. |
| `20261204000000` | Adds desk assignments and capacity RPCs; backfills desks and enables unique active-desk assignments. | Existing desk values, duplicate assignments, and active counts are unverified. |
| `20261204010000` | Persists account roles; backfills profile roles/teacher application state; removes an obsolete enrollment RPC. | Auth metadata, current roles, and application statuses are unverified. |
| `20261209000000` | Enforces teacher ownership, six active students, free-desk transfer assignment, and parent historical reads; tightens student creation grants. | Existing policies, constraints, links, and triggers are unverified. |
| `20261209010000` | Adds `create_parent_student_link`, executable only by `service_role`. | Function/ACL presence and dependency on the prior teacher-hardening migration are unverified. |

If the supplied five-table inventory is exhaustive, many later support tables
are not listed; that still is not sufficient proof to apply their migrations.
If it is not exhaustive, there may be name collisions. Both cases require a
catalog snapshot before deployment.

## Data and security risks to resolve before deployment

1. **Policy replacement:** migration `20260404000001` dynamically drops all
   policies on the five named base tables before installing its policy set.
   Existing policies not represented in that file would be lost. Compare every
   policy and effective grant first.
2. **Answer-key deletion:** migration `20261202000000` runs
   `DELETE FROM public.activity_answer_keys` and then inserts its canonical
   seed. Any production-only/custom keys would be removed. Compare and back up
   that table before considering the migration.
3. **Desk backfill:** `20261204000000` assigns desk numbers to at most six
   students per owner and creates a unique active-desk index. Check for more
   than six active students, duplicate desks, and rows left without a desk
   before applying it.
4. **Account-role backfill:** `20261204010000` updates roles and teacher
   application statuses from existing account/application information. Verify
   all affected account IDs and approval outcomes before execution.
5. **Session changes:** `20261127000000` closes/revokes existing learning or
   practice sessions as part of hardening. This should not be treated as a
   harmless schema-only change during active student use.
6. **Legacy invitation API:** frontend invitation screens/calls are absent,
   but invitation tables and RPCs are retained. The migration chain grants
   invitation RPC execution to `authenticated`; users may still call those
   RPCs directly unless a later, reviewed migration disables the obsolete
   workflow. Do not drop the table or erase records as a shortcut.
7. **Migration-time transfer behavior:** earlier definitions of transfer
   functions delete student access rows broadly; later definitions narrow
   cleanup to teacher links. The migrations mostly replace function bodies
   rather than invoking transfers, but do not expose the app between partial
   migration states. Confirm the final deployed function preserves parent
   links.
8. **Permanent deletion:** the teacher-authorized deletion RPC intentionally
   removes a student's progress, reviews, links, and sessions when called.
   This is a runtime action, not a migration backfill; confirm its authorization
   and expected operator workflow before enabling it.
9. **Parent-account deployment:** the Edge Function requires
   `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
   and exact `APP_ORIGIN` server-side settings, with JWT verification enabled.
   No service-role key belongs in frontend configuration. The function and
   migration have not been deployed or live-tested.
10. **Capacity test contract:** the intermediate
    `20261127000000` migration and its contract test describe an eight-student
    threshold; later migrations set the final classroom limit to six. The
    final trigger and creation/restore paths enforce six in local source, but
    tests should make clear they are asserting historical intermediate
    behavior versus the final deployed contract.

## Safe forward-only reconciliation sequence

This is the safe sequence to follow after read-only production access is
available; it does not authorize applying anything now.

1. Keep production and migration history unchanged. Do not use `db push`,
   `db reset`, `migration repair`, or run SQL that writes, deletes, or alters
   objects.
2. Verify the selected project is exactly `chriozmurbdwjgprguga`, then retrieve
   the migration history, full definitions of the five base tables, all related
   constraints/indexes, RLS policies and grants, helper/RPC definitions and
   ACLs, regular triggers, and the `rls_auto_enable()` event-trigger
   registration. Record the results.
3. Read-only check the data conditions relevant to migrations: orphan profile
   IDs; student counts/desk collisions; parent and teacher access-link counts;
   active sessions; and existing activity-answer-key coverage. Use aggregate
   counts where possible; do not export passwords or personal details.
4. Compare the **complete effects** of each local migration with those
   definitions and data. Classify each as fully represented, partially
   represented, absent, or conflicting. Matching names alone are not a
   baseline.
5. Resolve conflicts in a staging copy first. Preserve existing policy
   behavior and parent links; explicitly review the policy replacement,
   answer-key reseed, role backfill, and desk backfill. Do not alter production
   data to make a migration pass.
6. Only after an approved object-by-object reconciliation, apply the
   migrations that are genuinely absent in timestamp/dependency order, with
   a verified backup and staging run. Leave any partially represented
   migration unresolved until a reviewed forward-only reconciliation script
   accounts for its missing effects.
7. After an approved deployment, verify Auth, owner/parent/student isolation,
   student practice, progress/stars, six-seat creation/restoration, reviews,
   and parent account creation in staging before production cutover.

No versions were baselined or applied in this audit, so migration history
remains unchanged. There is no evidence-based exact production apply list yet.
The history reported as pending should remain pending until the catalog
comparison is complete.

## Later local-only change: teacher daily learning-time limits

The source now includes the optional limit migration
`20261210000000_teacher_controlled_daily_time_limit.sql`, owner-only teacher
settings, a student-facing budget read RPC, and database triggers that reject
over-limit learning-session updates and progress writes. The default is
unlimited. This is a new migration beyond the 14-version inventory described
above; it has not been applied to any database or verified in PostgreSQL.
Review and test it on a disposable local/staging database before considering
any deployment. The local Supabase stack is currently blocked because WSL 2
and Docker Desktop are missing, and a fresh local database also lacks a
verified baseline for the five existing BloomPath tables.

## Read-only SQL needed to finish the production comparison

These are inspection queries only. Run them in the trusted SQL editor for the
confirmed project; they do not alter database state. Run the data checks only
after confirming their tables and columns exist. A missing table/column is
itself a schema-comparison result; do not create it just to make a query work.

```sql
select version
from supabase_migrations.schema_migrations
order by version;
```

```sql
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
order by table_name, ordinal_position;
```

```sql
select c.relname as table_name,
       con.conname,
       con.contype,
       pg_get_constraintdef(con.oid) as definition
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join pg_constraint con on con.conrelid = c.oid
where n.nspname = 'public'
  and c.relkind in ('r', 'p')
order by c.relname, con.conname;
```

```sql
select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public'
order by tablename, indexname;
```

```sql
select tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;
```

```sql
select p.oid::regprocedure as function_signature,
       p.prosecdef as security_definer,
       p.proconfig as function_settings,
       pg_get_userbyid(p.proowner) as function_owner,
       p.proacl as function_acl,
       pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.prokind = 'f'
  and p.proname in (
    'is_student_owner', 'has_student_access', 'can_manage_student',
    'rls_auto_enable', 'is_approved_teacher', 'can_view_student',
    'create_student', 'restore_student', 'create_student_at_desk',
    'lookup_classroom_roster', 'login_student_with_secret',
    'submit_activity_attempt', 'get_activity_questions',
    'check_question_answer', 'create_parent_student_link',
    'request_ownership_transfer', 'accept_ownership_transfer',
    'create_invitation', 'redeem_invitation', 'remove_student_access',
    'end_student_learning_session'
  )
order by p.oid::regprocedure::text;
```

```sql
select trigger_schema, event_object_table, trigger_name, action_timing,
       event_manipulation, action_statement
from information_schema.triggers
where trigger_schema = 'public'
order by event_object_table, trigger_name;
```

```sql
select e.evtname, e.evtevent, e.evtenabled,
       p.oid::regprocedure as function_signature,
       pg_get_userbyid(p.proowner) as function_owner,
       p.prosecdef, p.proconfig, p.proacl
from pg_event_trigger e
join pg_proc p on p.oid = e.evtfoid
where p.proname = 'rls_auto_enable';
```

```sql
select owner_id, count(*) as active_students,
       count(*) filter (where desk_number is null) as no_desk
from public.students
where is_active
group by owner_id
having count(*) > 6 or count(*) filter (where desk_number is null) > 0
order by owner_id;
```

```sql
select owner_id, desk_number, count(*) as active_students_at_desk
from public.students
where is_active and desk_number is not null
group by owner_id, desk_number
having count(*) > 1
order by owner_id, desk_number;
```

```sql
select access_role, count(*) as link_count
from public.student_access
group by access_role
order by access_role;
```

```sql
select activity_id, difficulty, count(*) as answer_key_count
from public.activity_answer_keys
group by activity_id, difficulty
order by activity_id, difficulty;
```

```sql
select account_role, count(*) as profile_count
from public.profiles
group by account_role
order by account_role;
```

## Verification record

- `npm test`: passed, 11 test files / 122 tests.
- `npm run build`: passed; Vite produced the multi-page production build.
- These are local code/static-contract checks. They do not prove the production
  database schema, RLS, Auth settings, Edge Function, migration compatibility,
  or any live teacher/student/parent workflow.
- No migration was run, no production data was queried or changed, and no
  migration history was repaired.
