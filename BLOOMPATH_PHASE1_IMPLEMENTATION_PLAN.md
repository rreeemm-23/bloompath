# BloomPath Phase 1 implementation plan

Date: 2026-12-16  
Scope: staging only; planning and read-only repository inspection. No database changes or account changes have been made.

## Confirmed workflow and authorization requirements

Teacher login → add student and show unique credentials once → student enters the teacher-generated classroom code and username, selects their assigned avatar, enters their secret/password, and logs in without a teacher session on that device → complete an activity → teacher sees saved progress.

The user has directed that existing migration files remain untouched. All database work will be forward-only after remote migration history is read. Only approved teachers may add, archive, or request deletion of students. Parents and student sessions must never receive those permissions. Progress and reviews must remain when access is removed or a student is archived.

The current source already has server-graded activity submission, saved progress, teacher progress views, and server-issued student practice tokens. The proposed work keeps these paths and changes how student credentials and practice sessions are created and transported.

## Read-only staging investigation status

The CLI `whoami` check was retried with network access. It failed with `WhoamiNetworkError` / `TransportError`; the current Windows profile has no Supabase CLI access-token file. `.env.staging.local` contains only the frontend project URL and publishable key. These cannot inspect PostgreSQL catalogs or the protected migration ledger. No credentials were printed. No CLI link was made and no database command was run.

The known read-only HTTP results remain: Auth health succeeded; the `profiles`, `students`, `student_access`, `progress`, and `invite_codes` REST requests returned `PGRST205`. Physical table presence, API schema exposure, actual RLS/constraints/triggers/function grants, and remote migration history therefore remain unresolved. Do not finalize or apply baseline DDL until these results are available.

## Exact proposed migration files

### Conditional baseline

**Candidate:** `supabase/migrations/20260403000000_bloompath_core_baseline.sql`

Add only if read-only catalog inspection proves the core relations are physically absent and remote migration history allows this ordering. It would define the five assumed relations (`profiles`, `students`, `student_access`, `progress`, and `invite_codes`) with verified column types, keys, foreign keys, indexes, and initial RLS/grants. It must stop if any relation already exists, rather than masking partial drift with `IF NOT EXISTS`.

This filename and SQL are not final: the remote ledger may make an earlier version unsafe or impossible to reconcile, and catalog results are needed to know whether a baseline is needed at all. If relations exist but are not exposed, the repair is staging API schema exposure/cache configuration and no baseline migration.

### Forward Phase 1 migration

**Candidate:** `supabase/migrations/20261216000000_phase1_teacher_student_credentials.sql`

Use a forward-only migration after the latest confirmed remote version. The timestamp is valid only if the remote history is compatible with the local chain through `20261215000000`; choose the final version after comparing the ledgers. Do not rewrite `20261210010000_repair_demo_teacher_role_and_auth_trigger.sql` if it is already applied.

Planned SQL changes:

1. Guard required relations and columns so the migration fails before DDL when the verified baseline is absent or drifted.
2. Preserve and repair the existing teacher Auth identity only: insert its missing `profiles` row from its already-confirmed Auth row using `ON CONFLICT (id) DO NOTHING`; then set its verified `account_role` to `teacher` and ensure teacher approval. Do not call Auth signup or create another identity. Install/replace the role-aware `auth.users` trigger so future Auth users receive profiles and teacher role/approval behavior remains consistent.
3. Extend the private `student_credentials` store with a normalized unique classroom username, salted password hash, and reset-required marker. Add a unique index. Keep hashes private and preserve existing credential/student records.
4. Ensure the existing classroom-code rotation RPC remains teacher-only, with its current hash-at-rest design; add no public code-read function. The current final migration revokes that RPC, and the dashboard does not expose classroom-code management, so the forward migration must restore an authenticated-teacher-only grant and the dashboard must offer generate/rotate and one-time display.
5. Add a teacher-authorized atomic creation RPC that validates approved teacher, owned classroom, seat/capacity, and student fields; creates the student and credential row together; generates a unique username and one-time initial password; stores only a salted slow hash; returns credentials once to that teacher. New credential setup must bind the selected avatar to the student's stored avatar. Add a teacher-only reset RPC for existing students, also returning a password once. Remove the hard-coded `apple` secret from new student creation.
6. Add an anonymous/authenticated login RPC accepting classroom code, username, assigned avatar, and secret/password. It resolves the active classroom to its approved teacher; verifies the student belongs to that classroom and the avatar matches the stored assignment; verifies the password hash; throttles failures using locked credential state; then serializes by student ID, revokes the prior active session for that student, and issues a new short-lived practice capability. Return generic errors and only the matched student's display metadata. Never return a hash or password or expose the roster before authentication.
7. Keep `student_credentials` inaccessible by direct `anon`/`authenticated` table grants and RLS; grant browser roles only `EXECUTE` on narrowly scoped RPCs. Revoke the old picture-secret login and obsolete create signatures after the new functions are available. Keep activity/RPC grants intact.
8. Backfill unique usernames for current student rows without changing owners or progress. Existing rows get reset-required credentials rather than fabricated passwords; teacher reset issues a password when requested.
9. Require `is_approved_teacher(auth.uid())` and ownership checks inside add/archive/credential-reset/credential-rotation functions. Keep parent/student roles out of those grants. Preserve progress and reviews when access is removed or a student is archived; revocation ends affected active sessions but does not delete saved history.
10. Keep hard-delete behavior fail-closed. The existing `delete_student` implementation deletes progress/reviews and its execute privilege is revoked by the local security migration. To honor the no-data-loss constraint, any teacher-facing “delete” operation in Phase 1 should be a soft delete/archive that retains progress and reviews; do not restore hard-delete grants.
11. Preserve existing server-side `is_valid_practice_session`, activity catalog/answer-key checks, sequential progression, `progress` inserts, and teacher-owned progress reads. The login RPC must set `launched_by` to the verified classroom owner, preserving student-to-teacher scoping used by current session and learning-time functions.

The precise column definitions and function bodies depend on the physical staging catalog, extensions installed, current constraints, and migration history. This is a design contract, not executable SQL; generating exact deployable SQL before that inspection would guess at existing state.

## Exact proposed application files

### Core authentication and dashboard

- `pages/login.html` — retain the existing teacher email/password form; replace the supervised-only student panel with classroom-code, username, assigned-avatar, and secret/password fields plus accessible messages.
- `js/login-page.js` — keep teacher Auth sign-in and role check, remove the student requirement that a teacher is already signed in, call the independent login gateway, and route the authenticated student to `activities.html`.
- `js/auth.js` — change only if the confirmed teacher username is not the existing email. Current Auth path accepts email only. If the teacher has a non-email username, use a narrowly scoped server resolver; never expose an email-lookup endpoint that permits account enumeration.
- `pages/dashboard.html` — add teacher-only classroom-code generate/rotate controls, an accessible one-time credential result area, and reset-credentials action for existing learners.
- `js/dashboard-page.js` — display the classroom code only when generated/rotated; consume the credential-returning creation/reset RPC; display student credentials once for the teacher to deliver; leave roster, dashboard, ownership, parent, review, and progress behavior intact.
- `js/students.js` — use the new atomic creation/reset RPCs and implement independent student login/session lifecycle while preserving teacher-only management checks.
- `js/profiles.js` — reuse the existing avatar catalog for the login selector; PostgreSQL must still verify that the selected avatar matches the student's assigned value.

### Activity session token transport

The current implementation stores a reusable four-hour practice bearer token in `sessionStorage`. To satisfy the literal “do not expose reusable secrets to the browser” requirement, the plan moves that token to an `HttpOnly; Secure` cookie issued by a session gateway. The password must still be entered transiently in the student login form and sent over TLS for verification; it will not be echoed, logged, stored client-side, or returned by the RPC.

- Add `supabase/functions/student-session-gateway/index.ts` — broker student login and the existing token-scoped session/profile/progress/activity RPCs; read token only from the HttpOnly cookie, validate Origin, use a strict CORS allowlist, and return only the fields each UI call needs.
- `supabase/config.toml` — configure gateway JWT verification appropriately for passwordless student entry; the function itself must authenticate each request from the HttpOnly practice cookie and enforce the exact action allowlist.
- `js/students.js`, `js/progress.js`, `js/screen-time.js`, and `js/bloom-buddy.js` — route token-scoped calls through the gateway and stop reading/passing `practiceToken` from JavaScript. Keep the existing activity engine, answer checking, server-side grading, learning-time accounting, and Buddy feature contracts.
- `supabase/functions/bloom-buddy/index.ts` — accept the gateway-authenticated student session context rather than a raw browser-supplied practice token, if the current Buddy endpoint remains in use.

An `HttpOnly` cookie must be same-site or the staging site must support credentialed cross-origin cookies. Browser third-party-cookie restrictions can block a cookie set by a Supabase `*.supabase.co` function when the app is on a different site. Before implementation, the staging website origin must be checked; if cross-site cookies are blocked, use a same-origin staging proxy/custom domain. Do not silently fall back to exposing the reusable token in JavaScript.

### Verification files

- Update `tests/login-page.test.js`, `tests/backend-services.test.js`, and relevant student-session tests for credential login, one-time credentials, no direct hash reads, and replaced-session rejection.
- Add focused migration/RPC contract tests as appropriate. End-to-end acceptance remains a manual staging test after explicit migration approval; tests and migrations have not been run/applied in this planning phase.

## Security implications

- No student Auth identities are created; teacher’s existing Supabase Auth account is preserved. Students authenticate through a narrowly scoped RPC and have no email requirement.
- Student passwords are one-time-displayed to the teacher, hashed with the database’s salted password hashing function, never selected from a table, and never included in login responses or logs.
- Username is an identifier, not an authenticator. Login errors should not disclose whether username or password matched. Failed attempts use per-credential lock/cooldown and request-source throttling.
- A valid practice session is a bearer capability. The HttpOnly cookie keeps it out of page JavaScript, but cookie scope, origin, `SameSite`, CORS, and CSRF protections must be verified in the actual staging host.
- Login serializes on student ID and ends the previous active token only after successful credential verification. All existing RPCs continue validating token hash, student ID, active status, expiry, and session revocation.
- Database security remains fail-closed: credential tables stay private, direct table privileges remain revoked, and RLS is never disabled.

## Rollback plan

1. Take and verify a staging backup/snapshot before applying any approved migration.
2. Keep database changes additive. Do not delete students, profiles, Auth rows, progress, reviews, credential rows, or existing session history during rollback.
3. If the app fails acceptance, roll back the deployed frontend to the prior version and apply a reviewed forward-only compensating migration that revokes the new login/create/reset RPC grants and marks student credential login unavailable. Retain the new columns/hashes for diagnosis; do not `DROP` data-bearing objects automatically.
4. To return to the previous teacher-supervised learner flow, restore the prior frontend and reviewed `start_student_practice(uuid)` grant/implementation. Do not re-enable picture-secret login or the fixed `apple` creation fallback. Keep new credentials private and disabled until the forward migration is corrected.
5. Teacher profile repair is retained because it repairs the existing account; do not reverse its role/approval as a general rollback step.

## Approval gate and next required read-only result

No migration has been applied, no account was created, and no staging record was changed. Final SQL and baseline selection are blocked on remote catalog/history access and the staging website origin check. Run the read-only queries in `BLOOMPATH_STAGING_INVESTIGATION_REPORT.md` in the **staging SQL Editor**, then provide their result sets (they contain schema metadata only, not passwords or tokens). Alternatively, restore Supabase CLI access in this same Windows profile and share only the non-secret query output. After those results, replace the conditional file candidates above with exact migration order and executable SQL, then present the final plan for explicit approval.
