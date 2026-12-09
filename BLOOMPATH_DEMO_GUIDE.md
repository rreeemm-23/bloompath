# BloomPath local demo checklist

## Readiness status

The source build and automated tests can be run locally, but the authenticated
demo is **not yet verified**. Docker Desktop and WSL 2 are missing on the
current Windows machine, and the migration chain also requires a reviewed
baseline for five pre-existing tables. No local Auth, RLS, Edge Function, or
data-persistence flow has been tested. Do not use the production project for
the first demo run.

Resolve both blockers using [BLOOMPATH_LOCAL_SETUP_GUIDE.md](./BLOOMPATH_LOCAL_SETUP_GUIDE.md)
before creating demo accounts.

## Before the demo

- [ ] Start only the local Supabase stack and verify the browser API URL is
      `http://127.0.0.1:54321`.
- [ ] Apply the reviewed migrations to the local database only, including
      `20261210000000_teacher_controlled_daily_time_limit.sql`.
- [ ] Run `npm test` and `npm run build`.
- [ ] Verify `create-parent-account` is served locally with its local-only
      secrets. Never put its service-role key in the browser environment.
- [ ] Use separate disposable teacher and parent accounts and test students.

## Manual end-to-end checklist

### Teacher and classroom

- [ ] Register, log in, refresh, and log out as a teacher.
- [ ] Add a student; confirm the name, avatar, login picture, and assigned desk.
- [ ] Add six active students and confirm a seventh is rejected by the database.
- [ ] Use a second teacher account and confirm it cannot see or manage the first
      teacher's students.
- [ ] Set, change, and remove one student's daily learning-time limit.

### Student learning

- [ ] Log in with the classroom code and character/secret-picture credentials.
- [ ] Play all 13 activities: Find the letter, Count the objects, Counting
      Coins, Typing Garden, Match the shape, Match the colour, Matching pairs,
      What comes next?, Remember the sequence, How do I feel?, What do I need?,
      Morning routine, and What should I wear?
- [ ] Complete an activity, replay it, then refresh and log back in. Confirm
      progress persists and a permanent star is not duplicated.
- [ ] With a 5-minute limit, verify the activity stops, a later attempt does
      not award a star, refreshing does not restore remaining time, and the
      limit resets at midnight UTC. Do this only in the disposable local DB.

### Parent access and communications

- [ ] From the teacher's student profile, create a parent account with a new
      email and password. Confirm no email delivery is required.
- [ ] Log in as that parent and verify only the linked child's profile,
      progress, stars, reviews, and messages are visible.
- [ ] Confirm parent data is read-only and a parent cannot edit student
      progress, teacher reviews, or another family's records.
- [ ] Test teacher-parent messages, replies, Bloom Buddy notifications, and
      persistence after logout/login.
- [ ] Confirm a linked parent can read historical information for an archived
      student, but cannot start practice or create new messages.

## Evidence and limits

Record which checks were completed against local Supabase, which were only
covered by mocked automated tests, and which remain untested. A passing build
or mocked test is not evidence that production Auth, RLS, migrations, or
Edge Functions work. Do not run these checks against production.
