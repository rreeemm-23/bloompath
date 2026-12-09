# BloomPath remaining issues before a verified demo

## Blocking items

1. **Local Supabase cannot start here yet.** This Windows 10 Home account is
   not an administrator; WSL 2 and Docker Desktop are absent. An administrator
   must install them and restart Windows. See
   [BLOOMPATH_LOCAL_SETUP_GUIDE.md](./BLOOMPATH_LOCAL_SETUP_GUIDE.md).
2. **The migrations are not fresh-database-ready.** The first migration
   expects existing `profiles`, `students`, `student_access`, `progress`, and
   `invite_codes` tables with specific columns. The repository has no verified
   base-schema migration. A sanitized, reviewed, local-only baseline is needed
   before `supabase db reset` can apply the chain safely.
3. **Teacher-controlled daily limits are unverified.** The new migration
   `20261210000000_teacher_controlled_daily_time_limit.sql` adds the optional
   setting and database enforcement, but no PostgreSQL/Supabase instance was
   available to execute or exercise it. Do not deploy this migration until it
   passes on a disposable local/staging database.

## Still needs end-to-end testing

- Teacher signup/login/logout, six-seat capacity, classroom isolation, student
  add/archive/restore, and student login.
- Parent account creation through the Edge Function, linked-child-only
  visibility, read-only permissions, and archived-history access.
- All 13 activities, server-side grading, retries, unique star awards, and
  persistence across refresh/logout/login.
- Teacher reviews, notifications, parent-teacher messages, and their RLS.
- The new time-limit RPCs and triggers, including no-limit behavior,
  concurrent sessions, refresh resistance, and star blocking at the cap.
- Actual speech audibility, assistive-technology behavior, and responsive
  layouts on the demo device.

## Production and data boundary

- No migration was run, no production data/schema/policies/history were
  queried or changed, and no Edge Function was deployed.
- The production migration reconciliation remains unresolved because exact
  production table definitions, policies, grants, function bodies, and
  migration history were not available for comparison.
- Automated JavaScript tests and a Vite build are code-level checks only. They
  do not prove live or local database authorization, persistence, or
  compatibility.
