-- BloomPath Phase 1: Security, Capacity, Immutability, Classroom Login & Server-Side Grading.
-- Forward-only migration (strictly preserves all prior migrations).
-- NOT EXECUTED against any live database.

begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

do $$
begin
  if to_regclass('public.students') is null
     or to_regclass('public.student_access') is null
     or to_regclass('public.progress') is null
     or to_regclass('public.student_reviews') is null
     or to_regclass('public.student_practice_sessions') is null
     or to_regclass('public.learning_sessions') is null then
    raise exception 'BloomPath Phase 1 migration stopped: prerequisite schema tables are missing.';
  end if;

  if not exists (select 1 from pg_extension where extname = 'pgcrypto') then
    raise exception 'BloomPath Phase 1 migration stopped: pgcrypto extension is required.';
  end if;
end
$$;

-- ---------- 1. Student difficulty & session tracking columns ----------

alter table public.students
  add column if not exists difficulty text not null default 'easy';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.students'::regclass
      and conname = 'students_difficulty_check'
  ) then
    alter table public.students
      add constraint students_difficulty_check
      check (difficulty in ('easy', 'medium', 'hard'));
  end if;
end
$$;

alter table public.student_practice_sessions
  add column if not exists launch_source text not null default 'adult',
  add column if not exists classroom_code_version integer,
  add column if not exists revoked_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.student_practice_sessions'::regclass
      and conname = 'student_practice_sessions_launch_source_check'
  ) then
    alter table public.student_practice_sessions
      add constraint student_practice_sessions_launch_source_check
      check (launch_source in ('adult', 'classroom_code'));
  end if;
end
$$;

-- Close any legacy hash-based sessions cleanly during security cutover.
update public.student_practice_sessions
set ended_at = coalesce(ended_at, now()),
    revoked_reason = coalesce(revoked_reason, 'security_upgrade')
where ended_at is null;

update public.learning_sessions
set ended_at = coalesce(ended_at, least(now(), last_seen_at + interval '2 minutes')),
    duration_seconds = coalesce(
      duration_seconds,
      greatest(0, floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer)
    )
where ended_at is null;

-- ---------- 2. Progress columns & history-preserving student FKs ----------

alter table public.progress
  add column if not exists difficulty text,
  add column if not exists correct_answers integer,
  add column if not exists incorrect_answers integer,
  add column if not exists is_first_completion boolean;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.progress'::regclass
      and conname = 'progress_difficulty_check'
  ) then
    alter table public.progress
      add constraint progress_difficulty_check
      check (difficulty is null or difficulty in ('easy', 'medium', 'hard'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.progress'::regclass
      and conname = 'progress_answer_counts_check'
  ) then
    alter table public.progress
      add constraint progress_answer_counts_check
      check (
        (correct_answers is null or correct_answers >= 0)
        and (incorrect_answers is null or incorrect_answers >= 0)
      );
  end if;
end
$$;

-- Ensure progress.student_id can never cascade-delete learning history.
do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    where c.contype = 'f'
      and c.conrelid = 'public.progress'::regclass
      and c.confrelid = 'public.students'::regclass
  loop
    execute format('alter table public.progress drop constraint %I', v_conname);
  end loop;

  alter table public.progress
    add constraint bloompath_progress_student_fkey
    foreign key (student_id) references public.students(id) on delete restrict;
end
$$;

-- ---------- 3. Review immutability & safe account-deletion cascades ----------

alter table public.student_reviews
  add column if not exists teacher_name_snapshot text;

update public.student_reviews r
set teacher_name_snapshot = coalesce(nullif(trim(p.full_name), ''), 'Former teacher')
from public.profiles p
where p.id = r.teacher_id
  and r.teacher_name_snapshot is null;

alter table public.student_reviews
  alter column teacher_id drop not null;

do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    where c.contype = 'f'
      and c.conrelid = 'public.student_reviews'::regclass
      and c.confrelid in ('public.students'::regclass, 'public.profiles'::regclass)
  loop
    execute format('alter table public.student_reviews drop constraint %I', v_conname);
  end loop;

  alter table public.student_reviews
    add constraint bloompath_student_reviews_student_fkey
    foreign key (student_id) references public.students(id) on delete restrict;

  alter table public.student_reviews
    add constraint bloompath_student_reviews_teacher_fkey
    foreign key (teacher_id) references public.profiles(id) on delete set null;
end
$$;

create or replace function public.bloompath_prevent_review_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Teacher reviews are permanent and cannot be deleted.';
  end if;

  -- Permit only PostgreSQL ON DELETE SET NULL cascade when an author's profile is deleted.
  if tg_op = 'UPDATE'
     and old.teacher_id is not null
     and new.teacher_id is null
     and not exists (select 1 from public.profiles p where p.id = old.teacher_id)
     and new.id = old.id
     and new.student_id = old.student_id
     and new.review_type = old.review_type
     and new.content = old.content
     and new.teacher_name_snapshot is not distinct from old.teacher_name_snapshot
     and new.created_at = old.created_at
     and new.updated_at = old.updated_at then
    return new;
  end if;

  raise exception 'Teacher reviews are permanent and cannot be edited.';
end
$$;

drop trigger if exists bloompath_student_reviews_immutable on public.student_reviews;
create trigger bloompath_student_reviews_immutable
before update or delete on public.student_reviews
for each row execute function public.bloompath_prevent_review_mutation();

-- ---------- 4. New private security, classroom & curriculum tables ----------

create table public.teacher_classrooms (
  teacher_id uuid primary key references public.profiles(id) on delete cascade,
  code_hash text not null unique,
  classroom_code_version integer not null default 1 check (classroom_code_version > 0),
  is_active boolean not null default true,
  rotated_at timestamptz not null default now()
);

create table public.classroom_code_rate_limits (
  bucket_key text primary key,
  window_started_at timestamptz not null default now(),
  failed_count integer not null default 0 check (failed_count >= 0),
  cooldown_until timestamptz
);

create table public.student_credentials (
  student_id uuid primary key references public.students(id) on delete restrict,
  secret_object_hash text not null,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  cooldown_until timestamptz,
  updated_at timestamptz not null default now()
);

create table public.activity_catalog (
  activity_id text primary key,
  category text not null check (category in ('academics', 'recognition', 'memory', 'communication', 'living')),
  sequence_order integer not null unique check (sequence_order > 0),
  activity_type text not null check (activity_type in ('choice', 'pairs', 'order', 'typing', 'sequence')),
  is_active boolean not null default true
);

create table public.activity_answer_keys (
  id uuid primary key default gen_random_uuid(),
  activity_id text not null references public.activity_catalog(activity_id) on delete restrict,
  difficulty text not null check (difficulty in ('easy', 'medium', 'hard')),
  question_index integer not null check (question_index >= 0),
  prompt text not null,
  options_json jsonb not null default '[]'::jsonb,
  answer_payload jsonb not null,
  unique (activity_id, difficulty, question_index)
);

create table public.activity_question_attempts (
  id uuid primary key default gen_random_uuid(),
  progress_id uuid not null references public.progress(id) on delete restrict,
  student_id uuid not null references public.students(id) on delete restrict,
  activity_id text not null references public.activity_catalog(activity_id) on delete restrict,
  question_index integer not null check (question_index >= 0),
  submitted_answer jsonb not null,
  is_correct boolean not null,
  attempt_number integer not null check (attempt_number > 0),
  created_at timestamptz not null default now()
);

create index activity_question_attempts_student_idx
  on public.activity_question_attempts (student_id, activity_id, created_at desc);

alter table public.teacher_classrooms enable row level security;
alter table public.classroom_code_rate_limits enable row level security;
alter table public.student_credentials enable row level security;
alter table public.activity_catalog enable row level security;
alter table public.activity_answer_keys enable row level security;
alter table public.activity_question_attempts enable row level security;

create policy bloompath_activity_catalog_select_all on public.activity_catalog
  for select to anon, authenticated using (is_active);
create policy bloompath_question_attempts_select_accessible on public.activity_question_attempts
  for select to authenticated using (public.can_view_student(student_id));

revoke all privileges on table
  public.teacher_classrooms,
  public.classroom_code_rate_limits,
  public.student_credentials,
  public.activity_catalog,
  public.activity_answer_keys,
  public.activity_question_attempts
  from public, anon, authenticated;

grant select on public.activity_catalog to anon, authenticated;
grant select on public.activity_question_attempts to authenticated;

-- ---------- 5. Seed canonical 13-activity catalog & baseline server answer keys ----------

insert into public.activity_catalog (activity_id, category, sequence_order, activity_type) values
  ('find-the-letter',       'academics',     1,  'choice'),
  ('count-the-objects',     'academics',     2,  'choice'),
  ('counting-coins',        'academics',     3,  'choice'),
  ('typing-garden',         'academics',     4,  'typing'),
  ('match-the-shape',       'recognition',   5,  'choice'),
  ('match-the-colour',      'recognition',   6,  'choice'),
  ('matching-pairs',        'memory',        7,  'pairs'),
  ('what-comes-next',       'memory',        8,  'choice'),
  ('remember-the-sequence', 'memory',        9,  'sequence'),
  ('how-do-i-feel',         'communication', 10, 'choice'),
  ('what-do-i-need',        'communication', 11, 'choice'),
  ('morning-routine',       'living',        12, 'order'),
  ('what-should-i-wear',    'living',        13, 'choice');

-- Seed canonical server-side grading keys across easy/medium/hard.
-- Phase 3 will enrich medium/hard difficulty prompts when frontend engines switch to server grading.
insert into public.activity_answer_keys (activity_id, difficulty, question_index, prompt, options_json, answer_payload)
select k.activity_id, d.difficulty, k.question_index, k.prompt, k.options_json, k.answer_payload
from (values
  -- 1. find-the-letter
  ('find-the-letter', 0, 'Which one is the letter A?', '[{"label":"A"},{"label":"O"},{"label":"T"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('find-the-letter', 1, 'Which one is the letter B?', '[{"label":"M"},{"label":"B"},{"label":"S"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('find-the-letter', 2, 'Which one is the letter C?', '[{"label":"L"},{"label":"K"},{"label":"C"}]'::jsonb, '{"answerIndex":2}'::jsonb),
  ('find-the-letter', 3, 'Which one is the letter D?', '[{"label":"B"},{"label":"D"},{"label":"P"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  -- 2. count-the-objects
  ('count-the-objects', 0, 'How many shapes can you see?', '[{"label":"2"},{"label":"3"},{"label":"4"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('count-the-objects', 1, 'How many shapes can you see?', '[{"label":"3"},{"label":"4"},{"label":"5"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('count-the-objects', 2, 'How many shapes can you see?', '[{"label":"2"},{"label":"3"},{"label":"5"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('count-the-objects', 3, 'How many shapes can you see?', '[{"label":"4"},{"label":"5"},{"label":"6"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  -- 3. counting-coins (Indian rupee denominations)
  ('counting-coins', 0, 'How many rupees do these coins make?', '[{"label":"₹2"},{"label":"₹3"},{"label":"₹5"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('counting-coins', 1, 'How many rupees do these coins make?', '[{"label":"₹4"},{"label":"₹5"},{"label":"₹7"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('counting-coins', 2, 'How many rupees do these coins make?', '[{"label":"₹6"},{"label":"₹7"},{"label":"₹10"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('counting-coins', 3, 'How many rupees do these coins make?', '[{"label":"₹8"},{"label":"₹10"},{"label":"₹12"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  -- 4. typing-garden
  ('typing-garden', 0, 'Letter and Word Garden', '[]'::jsonb, '{"letters":["A","B","C","D","E","F","G","H"],"words":["CAT","SUN","BALL","FISH","APPLE","BOOK"]}'::jsonb),
  -- 5. match-the-shape
  ('match-the-shape', 0, 'Which shape is the same as this one?', '[{"label":"Circle"},{"label":"Star"},{"label":"Square"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('match-the-shape', 1, 'Which shape is the same as this one?', '[{"label":"Triangle"},{"label":"Diamond"},{"label":"Heart"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('match-the-shape', 2, 'Which shape is the same as this one?', '[{"label":"Circle"},{"label":"Triangle"},{"label":"Heart"}]'::jsonb, '{"answerIndex":2}'::jsonb),
  ('match-the-shape', 3, 'Which shape is the same as this one?', '[{"label":"Rectangle"},{"label":"Square"},{"label":"Diamond"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  -- 6. match-the-colour
  ('match-the-colour', 0, 'Which colour is the same as this one?', '[{"label":"Blue"},{"label":"Red"},{"label":"Yellow"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('match-the-colour', 1, 'Which colour is the same as this one?', '[{"label":"Yellow"},{"label":"Purple"},{"label":"Blue"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('match-the-colour', 2, 'Which colour is the same as this one?', '[{"label":"Blue"},{"label":"Green"},{"label":"Purple"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('match-the-colour', 3, 'Which colour is the same as this one?', '[{"label":"Orange"},{"label":"Yellow"},{"label":"Purple"}]'::jsonb, '{"answerIndex":2}'::jsonb),
  -- 7. matching-pairs
  ('matching-pairs', 0, 'Match the shape pairs', '[]'::jsonb, '{"pairCount":4}'::jsonb),
  -- 8. what-comes-next
  ('what-comes-next', 0, 'What comes next in the pattern?', '[{"label":"Blue circle"},{"label":"Orange square"},{"label":"Green triangle"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('what-comes-next', 1, 'What comes next in the pattern?', '[{"label":"Red heart"},{"label":"Yellow star"},{"label":"Blue circle"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('what-comes-next', 2, 'What number comes next?', '[{"label":"4"},{"label":"5"},{"label":"2"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('what-comes-next', 3, 'What comes next in the pattern?', '[{"label":"Purple circle"},{"label":"Blue circle"},{"label":"Yellow circle"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  -- 9. remember-the-sequence
  ('remember-the-sequence', 0, 'Remember the picture order', '[]'::jsonb, '{"sequence":["sun","flower"]}'::jsonb),
  -- 10. how-do-i-feel
  ('how-do-i-feel', 0, 'How does this face feel?', '[{"label":"Happy"},{"label":"Sad"},{"label":"Tired"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('how-do-i-feel', 1, 'How does this face feel?', '[{"label":"Angry"},{"label":"Happy"},{"label":"Tired"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('how-do-i-feel', 2, 'Which face looks happy?', '[{"label":"Sad"},{"label":"Happy"},{"label":"Angry"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('how-do-i-feel', 3, 'Which face looks tired?', '[{"label":"Tired"},{"label":"Happy"},{"label":"Angry"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  -- 11. what-do-i-need
  ('what-do-i-need', 0, 'You feel thirsty. What do you need?', '[{"label":"A drink"},{"label":"Some food"},{"label":"A rest"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('what-do-i-need', 1, 'You feel hungry. What do you need?', '[{"label":"A drink"},{"label":"Some food"},{"label":"A rest"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('what-do-i-need', 2, 'You feel tired. What do you need?', '[{"label":"A drink"},{"label":"Some food"},{"label":"A rest"}]'::jsonb, '{"answerIndex":2}'::jsonb),
  ('what-do-i-need', 3, 'You do not understand something. What can you ask for?', '[{"label":"Help"},{"label":"A drink"},{"label":"Some food"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  -- 12. morning-routine
  ('morning-routine', 0, 'Put the morning steps in order', '[{"label":"Wake up"},{"label":"Get dressed"},{"label":"Eat breakfast"},{"label":"Go to school"}]'::jsonb, '{"orderedLabels":["Wake up","Get dressed","Eat breakfast","Go to school"]}'::jsonb),
  -- 13. what-should-i-wear
  ('what-should-i-wear', 0, 'It is very cold outside. What should you wear?', '[{"label":"Warm coat"},{"label":"T-shirt"},{"label":"Umbrella"}]'::jsonb, '{"answerIndex":0}'::jsonb),
  ('what-should-i-wear', 1, 'It is very hot. What is best to wear?', '[{"label":"Warm coat"},{"label":"T-shirt"}]'::jsonb, '{"answerIndex":1}'::jsonb),
  ('what-should-i-wear', 2, 'It is raining. What helps you stay dry?', '[{"label":"Umbrella"},{"label":"T-shirt"}]'::jsonb, '{"answerIndex":0}'::jsonb)
) as k(activity_id, question_index, prompt, options_json, answer_payload)
cross join (values ('easy'), ('medium'), ('hard')) as d(difficulty);

-- ---------- 6. Security helpers ----------

create or replace function public.hash_practice_token(p_raw_token text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select encode(pg_catalog.sha256(convert_to(p_raw_token, 'UTF8')), 'hex')
$$;

create or replace function public.teacher_active_student_count(p_teacher_id uuid)
returns integer
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select count(distinct s.id)::integer
  from public.students s
  where s.is_active
    and (
      s.owner_id = p_teacher_id
      or exists (
        select 1
        from public.student_access a
        where a.student_id = s.id
          and a.adult_id = p_teacher_id
          and a.access_role = 'teacher'
      )
    )
$$;

create or replace function public.is_valid_practice_session(
  p_student_id uuid,
  p_practice_token text
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_token_hash text;
  v_session public.student_practice_sessions;
  v_student public.students;
  v_classroom public.teacher_classrooms;
begin
  if p_student_id is null or p_practice_token is null or p_practice_token !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  v_token_hash := public.hash_practice_token(p_practice_token);

  select ps.* into v_session
  from public.student_practice_sessions ps
  where ps.student_id = p_student_id
    and ps.token_hash = v_token_hash
    and ps.ended_at is null
    and ps.expires_at > now();
  if not found then return false; end if;

  select s.* into v_student
  from public.students s
  where s.id = p_student_id and s.is_active;
  if not found then return false; end if;

  if v_session.launch_source = 'classroom_code' then
    if not public.is_approved_teacher(v_session.launched_by) then return false; end if;
    if not (
      v_student.owner_id = v_session.launched_by
      or exists (
        select 1 from public.student_access a
        where a.student_id = v_student.id
          and a.adult_id = v_session.launched_by
          and a.access_role = 'teacher'
      )
    ) then
      return false;
    end if;

    select tc.* into v_classroom
    from public.teacher_classrooms tc
    where tc.teacher_id = v_session.launched_by
      and tc.is_active
      and tc.classroom_code_version = v_session.classroom_code_version;
    return found;
  end if;

  return (
    v_student.owner_id = v_session.launched_by
    or exists (
      select 1
      from public.student_access a
      where a.student_id = v_student.id
        and a.adult_id = v_session.launched_by
        and (
          a.access_role = 'parent'
          or (a.access_role = 'teacher' and public.is_approved_teacher(v_session.launched_by))
        )
    )
  );
end
$$;

-- ---------- 7. Atomic 8-student limit, parent-preserving transfers & session revocation ----------

create or replace function public.create_student(p_name text, p_avatar text default '🌱')
returns public.students
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_student public.students;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teacher permission is required to create student profiles.';
  end if;
  if p_name is null or length(trim(p_name)) not between 1 and 100 then
    raise exception 'Student name must be between 1 and 100 characters.';
  end if;
  if p_avatar is null or length(trim(p_avatar)) not between 1 and 80 then
    raise exception 'Student avatar must be between 1 and 80 characters.';
  end if;

  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));
  if public.teacher_active_student_count(auth.uid()) >= 8 then
    raise exception 'Teachers can manage up to 8 active students at a time.';
  end if;

  insert into public.students (owner_id, name, avatar)
  values (auth.uid(), trim(p_name), trim(p_avatar))
  returning * into v_student;
  return v_student;
end
$$;

create or replace function public.restore_student(p_student_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_owner_id uuid;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to restore this student.';
  end if;

  select s.owner_id into v_owner_id
  from public.students s
  where s.id = p_student_id and not s.is_active
  for update;
  if not found then raise exception 'Archived student was not found.'; end if;

  perform pg_advisory_xact_lock(hashtext(v_owner_id::text), hashtext('teacher-capacity'));
  if public.teacher_active_student_count(v_owner_id) >= 8 then
    raise exception 'This teacher already manages the maximum of 8 active students.';
  end if;
  if auth.uid() <> v_owner_id then
    perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));
    if public.teacher_active_student_count(auth.uid()) >= 8 then
      raise exception 'Teachers can manage up to 8 active students at a time.';
    end if;
  end if;

  update public.students set is_active = true where id = p_student_id and not is_active;
  return true;
end
$$;

create or replace function public.redeem_invitation(p_code_hash text)
returns public.student_access
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_invite public.invite_codes;
  v_email text;
  v_email_confirmed_at timestamptz;
  v_access public.student_access;
  v_already_counts boolean;
begin
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid invitation code.';
  end if;
  select lower(u.email), u.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users u where u.id = auth.uid();
  if v_email is null or v_email_confirmed_at is null then
    raise exception 'A confirmed Parent or Teacher email address is required.';
  end if;

  select i.* into v_invite
  from public.invite_codes i
  where i.code_hash = p_code_hash
    and i.redeemed_at is null
    and i.revoked_at is null
    and i.expires_at > now()
  for update;
  if not found then raise exception 'Invitation is invalid, expired, or already used.'; end if;
  if v_invite.recipient_email is null or v_email <> lower(v_invite.recipient_email) then
    raise exception 'This invitation was created for a different email address.';
  end if;
  if not exists (
    select 1 from public.students s where s.id = v_invite.student_id and s.is_active
  ) then raise exception 'The student profile is no longer active.'; end if;

  if v_invite.access_role = 'teacher' then
    if not public.is_approved_teacher(auth.uid()) then
      raise exception 'Teacher approval is required before accepting this invitation.';
    end if;
    perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));
    select exists (
      select 1 from public.students s
      where s.id = v_invite.student_id and s.owner_id = auth.uid()
    ) or exists (
      select 1 from public.student_access a
      where a.student_id = v_invite.student_id and a.adult_id = auth.uid() and a.access_role = 'teacher'
    ) into v_already_counts;
    if not v_already_counts and public.teacher_active_student_count(auth.uid()) >= 8 then
      raise exception 'Teachers can manage up to 8 active students at a time.';
    end if;
  end if;

  select a.* into v_access
  from public.student_access a
  where a.adult_id = auth.uid() and a.student_id = v_invite.student_id
  for update;
  if found and v_access.access_role <> v_invite.access_role then
    raise exception 'This account already has a different access assignment for this student.';
  elsif not found then
    insert into public.student_access (adult_id, student_id, access_role)
    values (auth.uid(), v_invite.student_id, v_invite.access_role)
    returning * into v_access;
  end if;

  update public.invite_codes
  set redeemed_by = auth.uid(), redeemed_at = now()
  where id = v_invite.id and redeemed_at is null and revoked_at is null;
  if not found then raise exception 'Invitation was redeemed by another request.'; end if;
  return v_access;
end
$$;

create or replace function public.remove_student_access(p_student_id uuid, p_adult_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to change student access.';
  end if;

  delete from public.student_access
  where student_id = p_student_id and adult_id = p_adult_id;
  if not found then raise exception 'Access assignment was not found.'; end if;

  -- Immediately revoke any practice/learning sessions launched by the removed adult.
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'access_removed')
  where student_id = p_student_id
    and launched_by = p_adult_id
    and ended_at is null;

  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where student_id = p_student_id
    and adult_id = p_adult_id
    and ended_at is null;

  return true;
end
$$;

create or replace function public.accept_ownership_transfer(p_code_hash text)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_transfer public.ownership_transfer_requests;
  v_student_id uuid;
  v_email text;
  v_old_owner uuid;
  v_email_confirmed_at timestamptz;
  v_already_assigned boolean;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Only a confirmed, approved teacher can accept a student transfer.';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid transfer code.';
  end if;
  select t.student_id into v_student_id
  from public.ownership_transfer_requests t
  where t.code_hash = p_code_hash
    and t.accepted_at is null and t.revoked_at is null and t.expires_at > now();
  if not found then raise exception 'Transfer request is invalid, expired, or already used.'; end if;

  perform 1 from public.students s where s.id = v_student_id for update;
  if not found then raise exception 'Student profile was not found.'; end if;

  select lower(u.email), u.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users u where u.id = auth.uid();

  select t.* into v_transfer
  from public.ownership_transfer_requests t
  where t.code_hash = p_code_hash
    and t.accepted_at is null and t.revoked_at is null and t.expires_at > now()
  for update;
  if not found then raise exception 'Transfer request is invalid, expired, or already used.'; end if;
  if v_email is null or v_email_confirmed_at is null or v_email <> lower(v_transfer.recipient_email) then
    raise exception 'This transfer is intended for a different email address.';
  end if;

  select s.owner_id into v_old_owner
  from public.students s
  where s.id = v_transfer.student_id
    and s.owner_id = v_transfer.initiated_by and s.is_active
  for update;
  if not found then raise exception 'The student is no longer active or owned by the initiating teacher.'; end if;

  -- Enforce 8-student receiving teacher capacity atomically.
  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));
  select exists (
    select 1 from public.student_access a
    where a.student_id = v_transfer.student_id
      and a.adult_id = auth.uid()
      and a.access_role = 'teacher'
  ) into v_already_assigned;
  if not v_already_assigned and public.teacher_active_student_count(auth.uid()) >= 8 then
    raise exception 'Receiving teacher already manages the maximum of 8 active students.';
  end if;

  update public.students set owner_id = auth.uid() where id = v_transfer.student_id;

  -- Preserve parent links; revoke only prior teacher access and pending teacher invites/transfers.
  delete from public.student_access
  where student_id = v_transfer.student_id
    and access_role = 'teacher';

  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = v_transfer.student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = v_transfer.student_id
    and id <> v_transfer.id and accepted_at is null and revoked_at is null;

  -- Revoke all active practice/learning sessions so the previous teacher loses immediate access.
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'ownership_transfer')
  where student_id = v_transfer.student_id and ended_at is null;

  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where student_id = v_transfer.student_id and ended_at is null;

  update public.ownership_transfer_requests
  set accepted_by = auth.uid(), accepted_at = now()
  where id = v_transfer.id and accepted_at is null and revoked_at is null;
  if not found then raise exception 'Transfer request was already consumed.'; end if;

  insert into public.student_ownership_audit (
    student_id, old_owner_id, new_owner_id, actor_id, event_type
  ) values (
    v_transfer.student_id, v_old_owner, auth.uid(), auth.uid(), 'owner_transfer'
  );
  return v_transfer.student_id;
end
$$;

create or replace function public.admin_recover_student(
  p_student_id uuid,
  p_new_owner_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_old_owner uuid;
  v_already_assigned boolean;
begin
  if not public.is_platform_admin() then raise exception 'Administrator permission is required.'; end if;
  if p_reason is null or length(trim(p_reason)) not between 10 and 500 then
    raise exception 'A recovery reason between 10 and 500 characters is required.';
  end if;
  if not public.is_approved_teacher(p_new_owner_id) then
    raise exception 'Receiving account must be an approved teacher.';
  end if;

  select s.owner_id into v_old_owner
  from public.students s where s.id = p_student_id for update;
  if not found then raise exception 'Student profile was not found.'; end if;
  if v_old_owner = p_new_owner_id then raise exception 'Student already belongs to that teacher.'; end if;

  perform pg_advisory_xact_lock(hashtext(p_new_owner_id::text), hashtext('teacher-capacity'));
  select exists (
    select 1 from public.student_access a
    where a.student_id = p_student_id
      and a.adult_id = p_new_owner_id
      and a.access_role = 'teacher'
  ) into v_already_assigned;
  if not v_already_assigned and public.teacher_active_student_count(p_new_owner_id) >= 8 then
    raise exception 'Receiving teacher already manages the maximum of 8 active students.';
  end if;

  update public.students set owner_id = p_new_owner_id, is_active = true where id = p_student_id;
  delete from public.student_access where student_id = p_student_id and access_role = 'teacher';
  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and accepted_at is null;
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'admin_recovery')
  where student_id = p_student_id and ended_at is null;
  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where student_id = p_student_id and ended_at is null;

  insert into public.student_ownership_audit (
    student_id, old_owner_id, new_owner_id, actor_id, event_type, reason
  ) values (
    p_student_id, v_old_owner, p_new_owner_id, auth.uid(), 'admin_recovery', trim(p_reason)
  );
  return true;
end
$$;

-- ---------- 8. Immutable review creation (capturing author snapshot) ----------

create or replace function public.create_student_review(
  p_student_id uuid,
  p_review_type text,
  p_content text
)
returns public.student_reviews
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_review public.student_reviews;
  v_teacher_name text;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid())
     or not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission for this student is required.';
  end if;
  if p_review_type is null or p_review_type not in ('review', 'observation', 'feedback') then
    raise exception 'Choose a valid review type.';
  end if;
  if p_content is null or length(trim(p_content)) not between 1 and 4000 then
    raise exception 'Review text must be between 1 and 4000 characters.';
  end if;

  select coalesce(nullif(trim(p.full_name), ''), 'Teacher') into v_teacher_name
  from public.profiles p where p.id = auth.uid();

  insert into public.student_reviews (student_id, teacher_id, teacher_name_snapshot, review_type, content)
  values (p_student_id, auth.uid(), coalesce(v_teacher_name, 'Teacher'), p_review_type, trim(p_content))
  returning * into v_review;
  return v_review;
end
$$;

-- ---------- 9. Raw practice tokens & server-side verification ----------

create or replace function public.start_student_practice(p_student_id uuid)
returns table(practice_token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_raw_token text;
  v_token_hash text;
  v_expiry timestamptz;
begin
  if auth.uid() is null or not public.can_view_student(p_student_id) then
    raise exception 'You do not have access to this student.';
  end if;
  if not exists (select 1 from public.students s where s.id = p_student_id and s.is_active) then
    raise exception 'The student profile is not active.';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_student_id::text), hashtext('student-single-session'));
  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('student-practice'));

  -- Single active session per student and per launching adult.
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'replaced_by_new_session')
  where (student_id = p_student_id or launched_by = auth.uid())
    and ended_at is null;

  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where (student_id = p_student_id or adult_id = auth.uid())
    and ended_at is null;

  delete from public.student_practice_sessions
  where expires_at < now() - interval '1 day';

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_token_hash := public.hash_practice_token(v_raw_token);
  v_expiry := now() + interval '4 hours';

  insert into public.student_practice_sessions (
    student_id, launched_by, token_hash, expires_at, launch_source
  ) values (
    p_student_id, auth.uid(), v_token_hash, v_expiry, 'adult'
  );

  return query select v_raw_token, v_expiry;
end
$$;

drop function if exists public.get_student_practice_profile(uuid, text);
create function public.get_student_practice_profile(
  p_student_id uuid,
  p_practice_token text
)
returns table(id uuid, name text, avatar text, difficulty text)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select s.id, s.name, s.avatar, s.difficulty
  from public.students s
  where s.id = p_student_id
    and s.is_active
    and public.is_valid_practice_session(p_student_id, p_practice_token)
$$;

drop function if exists public.get_student_practice_progress(uuid, text);
create function public.get_student_practice_progress(
  p_student_id uuid,
  p_practice_token text
)
returns table(
  activity_id text,
  category text,
  score integer,
  total integer,
  attempts integer,
  difficulty text,
  is_first_completion boolean,
  completed_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select p.activity_id, p.category, p.score, p.total, p.attempts,
         p.difficulty, p.is_first_completion, p.completed_at
  from public.progress p
  where p.student_id = p_student_id
    and public.is_valid_practice_session(p_student_id, p_practice_token)
  order by p.completed_at desc
$$;

drop function if exists public.end_student_practice(uuid, text);
create function public.end_student_practice(
  p_student_id uuid,
  p_practice_token text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_token_hash text;
  v_launched_by uuid;
begin
  if p_practice_token is null or p_practice_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Active student practice session was not found.';
  end if;
  v_token_hash := public.hash_practice_token(p_practice_token);

  update public.student_practice_sessions
  set ended_at = now(),
      revoked_reason = 'student_logout'
  where student_id = p_student_id
    and token_hash = v_token_hash
    and ended_at is null
  returning launched_by into v_launched_by;
  if not found then raise exception 'Active student practice session was not found.'; end if;

  update public.learning_sessions ls
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), ls.last_seen_at + interval '2 minutes') - ls.started_at)))::integer
      )
  where ls.student_id = p_student_id
    and ls.adult_id = v_launched_by
    and ls.ended_at is null;
  return true;
end
$$;

create or replace function public.start_learning_session(
  p_student_id uuid,
  p_activity_id text default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_session_id uuid;
begin
  if not public.can_view_student(p_student_id) then
    raise exception 'You do not have access to this student.';
  end if;
  if not exists (select 1 from public.students s where s.id = p_student_id and s.is_active) then
    raise exception 'The student profile is not active.';
  end if;
  if p_activity_id is not null and not exists (
    select 1 from public.activity_catalog c where c.activity_id = p_activity_id and c.is_active
  ) then
    raise exception 'Unknown learning activity.';
  end if;

  update public.learning_sessions s
  set ended_at = s.last_seen_at + interval '2 minutes',
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (s.last_seen_at + interval '2 minutes' - s.started_at)))::integer
      )
  where s.student_id = p_student_id
    and s.adult_id = auth.uid()
    and s.ended_at is null
    and s.last_seen_at < now() - interval '2 minutes';

  insert into public.learning_sessions (student_id, adult_id, activity_id)
  values (p_student_id, auth.uid(), p_activity_id)
  on conflict (adult_id, student_id) where ended_at is null and adult_id is not null
  do update set
    last_seen_at = now(),
    activity_id = coalesce(excluded.activity_id, public.learning_sessions.activity_id)
  returning id into v_session_id;
  return v_session_id;
end
$$;

drop function if exists public.start_student_learning_session(uuid, text, text);
create function public.start_student_learning_session(
  p_student_id uuid,
  p_activity_id text,
  p_practice_token text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_session_id uuid;
  v_launched_by uuid;
  v_token_hash text;
begin
  if not public.is_valid_practice_session(p_student_id, p_practice_token) then
    raise exception 'Active student practice session was not found.';
  end if;
  if p_activity_id is not null and not exists (
    select 1 from public.activity_catalog c where c.activity_id = p_activity_id and c.is_active
  ) then
    raise exception 'Unknown learning activity.';
  end if;

  v_token_hash := public.hash_practice_token(p_practice_token);
  select ps.launched_by into v_launched_by
  from public.student_practice_sessions ps
  where ps.student_id = p_student_id and ps.token_hash = v_token_hash and ps.ended_at is null;

  update public.learning_sessions ls
  set ended_at = ls.last_seen_at + interval '2 minutes',
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (ls.last_seen_at + interval '2 minutes' - ls.started_at)))::integer
      )
  where ls.student_id = p_student_id
    and ls.adult_id = v_launched_by
    and ls.ended_at is null
    and ls.last_seen_at < now() - interval '2 minutes';

  insert into public.learning_sessions (student_id, adult_id, activity_id)
  values (p_student_id, v_launched_by, p_activity_id)
  on conflict (adult_id, student_id) where ended_at is null and adult_id is not null
  do update set
    last_seen_at = now(),
    activity_id = coalesce(excluded.activity_id, public.learning_sessions.activity_id)
  returning id into v_session_id;
  return v_session_id;
end
$$;

drop function if exists public.heartbeat_student_learning_session(uuid, text);
create function public.heartbeat_student_learning_session(
  p_session_id uuid,
  p_practice_token text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_token_hash text;
begin
  if p_practice_token is null or p_practice_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Active student learning session was not found.';
  end if;
  v_token_hash := public.hash_practice_token(p_practice_token);

  update public.learning_sessions ls
  set last_seen_at = now()
  where ls.id = p_session_id
    and ls.ended_at is null
    and exists (
      select 1
      from public.student_practice_sessions ps
      where ps.student_id = ls.student_id
        and ps.launched_by = ls.adult_id
        and ps.token_hash = v_token_hash
        and public.is_valid_practice_session(ps.student_id, p_practice_token)
    );
  if not found then raise exception 'Active student learning session was not found.'; end if;
  return true;
end
$$;

drop function if exists public.end_student_learning_session(uuid, text);
create function public.end_student_learning_session(
  p_session_id uuid,
  p_practice_token text
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_duration integer;
  v_student_id uuid;
  v_launched_by uuid;
  v_token_hash text;
begin
  if p_practice_token is null or p_practice_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Active student practice session was not found.';
  end if;
  v_token_hash := public.hash_practice_token(p_practice_token);

  select ps.student_id, ps.launched_by
  into v_student_id, v_launched_by
  from public.student_practice_sessions ps
  where ps.token_hash = v_token_hash
    and public.is_valid_practice_session(ps.student_id, p_practice_token)
  for update of ps;
  if not found then raise exception 'Active student practice session was not found.'; end if;

  update public.learning_sessions ls
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), ls.last_seen_at + interval '2 minutes') - ls.started_at)))::integer
      )
  where ls.id = p_session_id
    and ls.student_id = v_student_id
    and ls.adult_id = v_launched_by
    and ls.ended_at is null
  returning ls.duration_seconds into v_duration;
  if found then return v_duration; end if;

  select ls.duration_seconds into v_duration
  from public.learning_sessions ls
  where ls.id = p_session_id
    and ls.student_id = v_student_id
    and ls.adult_id = v_launched_by
    and ls.ended_at is not null;
  if not found then raise exception 'Student learning session was not found.'; end if;
  return v_duration;
end
$$;

-- ---------- 10. Teacher classroom codes, secret objects & independent student login ----------

create or replace function public.rotate_teacher_classroom_code()
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_code text := '';
  v_hash text;
  v_i integer;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teacher permission is required to create a classroom code.';
  end if;

  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-classroom-code'));

  -- 10 characters from a 32-char unambiguous alphabet = 50 bits of entropy.
  v_bytes := extensions.gen_random_bytes(10);
  for v_i in 0..9 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, v_i) % 32) + 1, 1);
  end loop;
  v_hash := encode(pg_catalog.sha256(convert_to('bloompath-classroom:' || v_code, 'UTF8')), 'hex');

  insert into public.teacher_classrooms (teacher_id, code_hash, classroom_code_version, is_active, rotated_at)
  values (auth.uid(), v_hash, 1, true, now())
  on conflict (teacher_id) do update
  set code_hash = excluded.code_hash,
      classroom_code_version = public.teacher_classrooms.classroom_code_version + 1,
      is_active = true,
      rotated_at = now();

  -- Rotating the classroom code immediately revokes prior classroom-code sessions.
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'classroom_code_rotated')
  where launched_by = auth.uid()
    and launch_source = 'classroom_code'
    and ended_at is null;

  update public.learning_sessions ls
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), ls.last_seen_at + interval '2 minutes') - ls.started_at)))::integer
      )
  where ls.adult_id = auth.uid()
    and ls.ended_at is null
    and exists (
      select 1 from public.student_practice_sessions ps
      where ps.student_id = ls.student_id
        and ps.launched_by = auth.uid()
        and ps.launch_source = 'classroom_code'
        and ps.revoked_reason = 'classroom_code_rotated'
    );

  return substr(v_code, 1, 5) || '-' || substr(v_code, 6, 5);
end
$$;

create or replace function public.set_student_secret_object(
  p_student_id uuid,
  p_secret_object text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_object text;
  v_hash text;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to set a student secret object.';
  end if;

  v_object := lower(trim(coalesce(p_secret_object, '')));
  if v_object not in (
    'apple', 'star', 'butterfly', 'sun', 'book', 'cat',
    'ball', 'flower', 'fish', 'tree', 'moon', 'heart'
  ) then
    raise exception 'Choose a valid secret object.';
  end if;

  v_hash := extensions.crypt(
    'bloompath-secret:' || p_student_id::text || ':' || v_object,
    extensions.gen_salt('bf', 10)
  );

  insert into public.student_credentials (
    student_id, secret_object_hash, consecutive_failures, cooldown_until, updated_at
  ) values (
    p_student_id, v_hash, 0, null, now()
  )
  on conflict (student_id) do update
  set secret_object_hash = excluded.secret_object_hash,
      consecutive_failures = 0,
      cooldown_until = null,
      updated_at = now();

  return true;
end
$$;

create or replace function public.set_student_difficulty(
  p_student_id uuid,
  p_difficulty text
)
returns public.students
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_student public.students;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to change difficulty.';
  end if;
  if p_difficulty is null or p_difficulty not in ('easy', 'medium', 'hard') then
    raise exception 'Difficulty must be easy, medium, or hard.';
  end if;

  update public.students
  set difficulty = p_difficulty
  where id = p_student_id and is_active
  returning * into v_student;
  if not found then raise exception 'Active student was not found.'; end if;
  return v_student;
end
$$;

create or replace function public.lookup_classroom_roster(p_classroom_code text)
returns table(id uuid, name text, avatar text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_code text;
  v_hash text;
  v_teacher_id uuid;
  v_bucket text;
  v_headers jsonb;
  v_rate public.classroom_code_rate_limits;
begin
  v_code := upper(regexp_replace(coalesce(p_classroom_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if length(v_code) <> 10 then
    raise exception 'That classroom code did not match. Please try again.';
  end if;

  v_hash := encode(pg_catalog.sha256(convert_to('bloompath-classroom:' || v_code, 'UTF8')), 'hex');

  select tc.teacher_id into v_teacher_id
  from public.teacher_classrooms tc
  where tc.code_hash = v_hash
    and tc.is_active
    and public.is_approved_teacher(tc.teacher_id);

  if found then
    return query
    select s.id, s.name, s.avatar
    from public.students s
    where s.is_active
      and (
        s.owner_id = v_teacher_id
        or exists (
          select 1 from public.student_access a
          where a.student_id = s.id
            and a.adult_id = v_teacher_id
            and a.access_role = 'teacher'
        )
      )
    order by s.name asc, s.created_at asc;
    return;
  end if;

  -- Rate-limit only invalid lookups per caller network bucket so valid classrooms are never blocked.
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  v_bucket := encode(
    pg_catalog.sha256(convert_to(
      to_char(now() at time zone 'UTC', 'YYYY-MM-DD') || ':' ||
      coalesce(v_headers ->> 'x-forwarded-for', 'direct'),
      'UTF8'
    )),
    'hex'
  );

  select * into v_rate
  from public.classroom_code_rate_limits
  where bucket_key = v_bucket
  for update;

  if found and v_rate.cooldown_until is not null and v_rate.cooldown_until > now() then
    raise exception 'Too many classroom code attempts. Please wait a moment and try again.';
  end if;

  insert into public.classroom_code_rate_limits (bucket_key, window_started_at, failed_count, cooldown_until)
  values (v_bucket, now(), 1, null)
  on conflict (bucket_key) do update
  set failed_count = case
        when public.classroom_code_rate_limits.window_started_at < now() - interval '1 minute' then 1
        else public.classroom_code_rate_limits.failed_count + 1
      end,
      window_started_at = case
        when public.classroom_code_rate_limits.window_started_at < now() - interval '1 minute' then now()
        else public.classroom_code_rate_limits.window_started_at
      end,
      cooldown_until = case
        when (
          case
            when public.classroom_code_rate_limits.window_started_at < now() - interval '1 minute' then 1
            else public.classroom_code_rate_limits.failed_count + 1
          end
        ) >= 15 then now() + interval '1 minute'
        else null
      end;

  raise exception 'That classroom code did not match. Please try again.';
end
$$;

create or replace function public.login_student_with_secret(
  p_classroom_code text,
  p_student_id uuid,
  p_secret_object text
)
returns table(
  practice_token text,
  expires_at timestamptz,
  student_id uuid,
  name text,
  avatar text,
  difficulty text
)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_code text;
  v_code_hash text;
  v_classroom public.teacher_classrooms;
  v_student public.students;
  v_cred public.student_credentials;
  v_object text;
  v_failures integer;
  v_cooldown interval;
  v_raw_token text;
  v_token_hash text;
  v_expiry timestamptz;
begin
  v_code := upper(regexp_replace(coalesce(p_classroom_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_object := lower(trim(coalesce(p_secret_object, '')));
  if length(v_code) <> 10 or p_student_id is null or v_object = '' then
    raise exception 'That classroom code or picture did not match. Please try again.';
  end if;

  v_code_hash := encode(pg_catalog.sha256(convert_to('bloompath-classroom:' || v_code, 'UTF8')), 'hex');

  select tc.* into v_classroom
  from public.teacher_classrooms tc
  where tc.code_hash = v_code_hash
    and tc.is_active
    and public.is_approved_teacher(tc.teacher_id);
  if not found then
    raise exception 'That classroom code or picture did not match. Please try again.';
  end if;

  select s.* into v_student
  from public.students s
  where s.id = p_student_id
    and s.is_active
    and (
      s.owner_id = v_classroom.teacher_id
      or exists (
        select 1 from public.student_access a
        where a.student_id = s.id
          and a.adult_id = v_classroom.teacher_id
          and a.access_role = 'teacher'
      )
    );
  if not found then
    raise exception 'That classroom code or picture did not match. Please try again.';
  end if;

  select sc.* into v_cred
  from public.student_credentials sc
  where sc.student_id = v_student.id
  for update;
  if not found then
    raise exception 'That classroom code or picture did not match. Please try again.';
  end if;

  if v_cred.cooldown_until is not null and v_cred.cooldown_until > now() then
    raise exception 'Please wait a few seconds before trying your secret picture again.';
  end if;

  if extensions.crypt('bloompath-secret:' || v_student.id::text || ':' || v_object, v_cred.secret_object_hash)
       is distinct from v_cred.secret_object_hash then
    -- Progressive child-safe cooldown; never touches an existing active student session.
    v_failures := v_cred.consecutive_failures + 1;
    v_cooldown := case
      when v_failures < 3 then null
      when v_failures = 3 then interval '5 seconds'
      when v_failures = 4 then interval '15 seconds'
      else interval '60 seconds'
    end;
    update public.student_credentials
    set consecutive_failures = v_failures,
        cooldown_until = case when v_cooldown is null then null else now() + v_cooldown end,
        updated_at = now()
    where public.student_credentials.student_id = v_student.id;

    raise exception 'That classroom code or picture did not match. Please try again.';
  end if;

  -- Verified! Reset failures and only now replace any prior active session for this student.
  update public.student_credentials
  set consecutive_failures = 0,
      cooldown_until = null,
      updated_at = now()
  where public.student_credentials.student_id = v_student.id;

  perform pg_advisory_xact_lock(hashtext(v_student.id::text), hashtext('student-single-session'));
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'replaced_by_new_session')
  where public.student_practice_sessions.student_id = v_student.id
    and ended_at is null;

  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where public.learning_sessions.student_id = v_student.id
    and ended_at is null;

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_token_hash := public.hash_practice_token(v_raw_token);
  v_expiry := now() + interval '4 hours';

  insert into public.student_practice_sessions (
    student_id, launched_by, token_hash, expires_at, launch_source, classroom_code_version
  ) values (
    v_student.id, v_classroom.teacher_id, v_token_hash, v_expiry, 'classroom_code', v_classroom.classroom_code_version
  );

  return query select v_raw_token, v_expiry, v_student.id, v_student.name, v_student.avatar, v_student.difficulty;
end
$$;

-- ---------- 11. Server-side activity delivery, step check & progress grading ----------

create or replace function public.get_activity_questions(
  p_activity_id text,
  p_student_id uuid,
  p_practice_token text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_difficulty text;
  v_catalog public.activity_catalog;
  v_questions jsonb;
begin
  if not public.can_manage_student(p_student_id)
     and not public.is_valid_practice_session(p_student_id, p_practice_token) then
    raise exception 'A valid student session or teacher permission is required.';
  end if;

  select * into v_catalog
  from public.activity_catalog c
  where c.activity_id = p_activity_id and c.is_active;
  if not found then raise exception 'Unknown learning activity.'; end if;

  select s.difficulty into v_difficulty
  from public.students s where s.id = p_student_id and s.is_active;
  if not found then raise exception 'The student profile is not active.'; end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'question_index', k.question_index,
        'prompt', k.prompt,
        'options', k.options_json
      ) order by k.question_index
    ),
    '[]'::jsonb
  )
  into v_questions
  from public.activity_answer_keys k
  where k.activity_id = p_activity_id
    and k.difficulty = v_difficulty;

  return jsonb_build_object(
    'activity_id', v_catalog.activity_id,
    'category', v_catalog.category,
    'activity_type', v_catalog.activity_type,
    'sequence_order', v_catalog.sequence_order,
    'difficulty', v_difficulty,
    'questions', v_questions
  );
end
$$;

create or replace function public.check_question_answer(
  p_student_id uuid,
  p_activity_id text,
  p_question_index integer,
  p_answer jsonb,
  p_practice_token text default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_difficulty text;
  v_catalog public.activity_catalog;
  v_key public.activity_answer_keys;
begin
  if not public.can_manage_student(p_student_id)
     and not public.is_valid_practice_session(p_student_id, p_practice_token) then
    raise exception 'A valid student session or teacher permission is required.';
  end if;

  select * into v_catalog
  from public.activity_catalog c
  where c.activity_id = p_activity_id and c.is_active;
  if not found then raise exception 'Unknown learning activity.'; end if;

  select s.difficulty into v_difficulty
  from public.students s where s.id = p_student_id and s.is_active;
  if not found then raise exception 'The student profile is not active.'; end if;

  select * into v_key
  from public.activity_answer_keys k
  where k.activity_id = p_activity_id
    and k.difficulty = v_difficulty
    and k.question_index = p_question_index;
  if not found then raise exception 'Activity question was not found.'; end if;

  if v_catalog.activity_type = 'choice' then
    return (p_answer ? 'selectedIndex')
      and (p_answer ->> 'selectedIndex') ~ '^\d+$'
      and ((p_answer ->> 'selectedIndex')::integer = (v_key.answer_payload ->> 'answerIndex')::integer);
  end if;

  return false;
end
$$;

create or replace function public.submit_activity_attempt(
  p_student_id uuid,
  p_activity_id text,
  p_responses jsonb,
  p_turns integer default null,
  p_practice_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_catalog public.activity_catalog;
  v_difficulty text;
  v_attempts integer;
  v_is_first boolean;
  v_score integer := 0;
  v_total integer := 0;
  v_incorrect integer := 0;
  v_progress public.progress;
  v_key record;
  v_resp jsonb;
  v_is_correct boolean;
  v_expected_labels jsonb;
  v_submitted_labels jsonb;
begin
  if not public.can_manage_student(p_student_id)
     and not public.is_valid_practice_session(p_student_id, p_practice_token) then
    raise exception 'Approved teacher permission or a valid student practice session is required.';
  end if;

  select s.difficulty into v_difficulty
  from public.students s where s.id = p_student_id and s.is_active;
  if not found then raise exception 'The student profile is not active.'; end if;

  select * into v_catalog
  from public.activity_catalog c
  where c.activity_id = p_activity_id and c.is_active;
  if not found then raise exception 'Unknown learning activity.'; end if;

  -- Enforce sequential activity progression: all earlier active activities must be completed once.
  if exists (
    select 1
    from public.activity_catalog prev
    where prev.is_active
      and prev.sequence_order < v_catalog.sequence_order
      and not exists (
        select 1 from public.progress pr
        where pr.student_id = p_student_id and pr.activity_id = prev.activity_id
      )
  ) then
    raise exception 'Complete the earlier activities in sequence first.';
  end if;

  if p_responses is null or jsonb_typeof(p_responses) <> 'array' then
    raise exception 'Activity responses must be submitted as an array.';
  end if;
  if p_turns is not null and p_turns <= 0 then
    raise exception 'Turns must be a positive integer.';
  end if;

  -- Grade strictly against server-side activity_answer_keys.
  if v_catalog.activity_type = 'choice' then
    for v_key in
      select * from public.activity_answer_keys k
      where k.activity_id = p_activity_id and k.difficulty = v_difficulty
      order by k.question_index
    loop
      v_total := v_total + 1;
      v_resp := p_responses -> v_key.question_index;
      v_is_correct := (
        v_resp is not null
        and (v_resp ? 'selectedIndex')
        and (v_resp ->> 'selectedIndex') ~ '^\d+$'
        and ((v_resp ->> 'selectedIndex')::integer = (v_key.answer_payload ->> 'answerIndex')::integer)
        and coalesce((v_resp ->> 'firstTry')::boolean, true)
      );
      if v_is_correct then
        v_score := v_score + 1;
      else
        v_incorrect := v_incorrect + 1;
      end if;
    end loop;
  elsif v_catalog.activity_type = 'order' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_expected_labels := v_key.answer_payload -> 'orderedLabels';
    v_total := jsonb_array_length(v_expected_labels);
    for i in 0..(v_total - 1) loop
      v_resp := p_responses -> i;
      v_is_correct := (
        v_resp is not null
        and (v_resp ->> 'label') = (v_expected_labels ->> i)
        and coalesce((v_resp ->> 'firstTry')::boolean, true)
      );
      if v_is_correct then v_score := v_score + 1; else v_incorrect := v_incorrect + 1; end if;
    end loop;
  elsif v_catalog.activity_type = 'pairs' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_total := (v_key.answer_payload ->> 'pairCount')::integer;
    v_score := least(v_total, greatest(0, jsonb_array_length(p_responses)));
    v_incorrect := greatest(0, coalesce(p_turns, v_total) - v_total);
  elsif v_catalog.activity_type = 'sequence' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_expected_labels := v_key.answer_payload -> 'sequence';
    v_total := jsonb_array_length(v_expected_labels);
    v_submitted_labels := p_responses -> 0 -> 'sequence';
    if v_submitted_labels is not null and jsonb_typeof(v_submitted_labels) = 'array' then
      for i in 0..(v_total - 1) loop
        if (v_submitted_labels ->> i) = (v_expected_labels ->> i) then
          v_score := v_score + 1;
        else
          v_incorrect := v_incorrect + 1;
        end if;
      end loop;
    else
      v_incorrect := v_total;
    end if;
  elsif v_catalog.activity_type = 'typing' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_total := greatest(1, jsonb_array_length(p_responses));
    for i in 0..(jsonb_array_length(p_responses) - 1) loop
      v_resp := p_responses -> i;
      if upper(trim(coalesce(v_resp ->> 'typed', ''))) = upper(trim(coalesce(v_resp ->> 'target', '')))
         and coalesce((v_resp ->> 'firstTry')::boolean, true)
         and (
           (v_key.answer_payload -> 'letters') @> to_jsonb(upper(trim(coalesce(v_resp ->> 'target', ''))))
           or (v_key.answer_payload -> 'words') @> to_jsonb(upper(trim(coalesce(v_resp ->> 'target', ''))))
         ) then
        v_score := v_score + 1;
      else
        v_incorrect := v_incorrect + 1;
      end if;
    end loop;
  end if;

  if v_total <= 0 then
    raise exception 'Activity answer key is missing.';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_student_id::text), hashtext(p_activity_id));
  select coalesce(max(p.attempts), 0) + 1 into v_attempts
  from public.progress p
  where p.student_id = p_student_id and p.activity_id = p_activity_id;

  v_is_first := (v_attempts = 1);

  insert into public.progress (
    student_id, activity_id, category, score, total, turns, attempts,
    difficulty, correct_answers, incorrect_answers, is_first_completion, completed_at
  )
  values (
    p_student_id, p_activity_id, v_catalog.category, v_score, v_total, p_turns, v_attempts,
    v_difficulty, v_score, v_incorrect, v_is_first, now()
  )
  returning * into v_progress;

  for i in 0..(jsonb_array_length(p_responses) - 1) loop
    v_resp := p_responses -> i;
    insert into public.activity_question_attempts (
      progress_id, student_id, activity_id, question_index, submitted_answer, is_correct, attempt_number
    ) values (
      v_progress.id,
      p_student_id,
      p_activity_id,
      i,
      coalesce(v_resp, '{}'::jsonb),
      coalesce((v_resp ->> 'firstTry')::boolean, false),
      v_attempts
    );
  end loop;

  return jsonb_build_object(
    'progress_id', v_progress.id,
    'activity_id', v_progress.activity_id,
    'category', v_progress.category,
    'score', v_progress.score,
    'total', v_progress.total,
    'attempts', v_progress.attempts,
    'difficulty', v_progress.difficulty,
    'is_first_completion', v_progress.is_first_completion,
    'completed_at', v_progress.completed_at
  );
end
$$;

-- ---------- 12. Revoke insecure / destructive / mutable RPCs & grant least-privilege ACLs ----------

revoke all on function public.save_progress(uuid, text, text, integer, integer, integer, text) from public, anon, authenticated;
revoke all on function public.delete_student(uuid) from public, anon, authenticated;
revoke all on function public.update_student_review(uuid, text, text) from public, anon, authenticated;
revoke all on function public.delete_student_review(uuid) from public, anon, authenticated;
revoke all on function public.start_student_practice(uuid, text) from public, anon, authenticated;
revoke all on function public.bloompath_prevent_review_mutation() from public, anon, authenticated;

revoke all on function public.hash_practice_token(text) from public, anon, authenticated;
revoke all on function public.teacher_active_student_count(uuid) from public, anon, authenticated;
grant execute on function public.teacher_active_student_count(uuid) to authenticated, service_role;
revoke all on function public.is_valid_practice_session(uuid, text) from public, anon, authenticated;

revoke all on function public.start_student_practice(uuid) from public, anon;
grant execute on function public.start_student_practice(uuid) to authenticated;

revoke all on function public.get_student_practice_profile(uuid, text) from public;
grant execute on function public.get_student_practice_profile(uuid, text) to anon, authenticated;

revoke all on function public.get_student_practice_progress(uuid, text) from public;
grant execute on function public.get_student_practice_progress(uuid, text) to anon, authenticated;

revoke all on function public.end_student_practice(uuid, text) from public;
grant execute on function public.end_student_practice(uuid, text) to anon, authenticated;

revoke all on function public.start_student_learning_session(uuid, text, text) from public;
grant execute on function public.start_student_learning_session(uuid, text, text) to anon, authenticated;

revoke all on function public.heartbeat_student_learning_session(uuid, text) from public;
grant execute on function public.heartbeat_student_learning_session(uuid, text) to anon, authenticated;

revoke all on function public.end_student_learning_session(uuid, text) from public;
grant execute on function public.end_student_learning_session(uuid, text) to anon, authenticated;

revoke all on function public.rotate_teacher_classroom_code() from public, anon;
grant execute on function public.rotate_teacher_classroom_code() to authenticated;

revoke all on function public.set_student_secret_object(uuid, text) from public, anon;
grant execute on function public.set_student_secret_object(uuid, text) to authenticated;

revoke all on function public.set_student_difficulty(uuid, text) from public, anon;
grant execute on function public.set_student_difficulty(uuid, text) to authenticated;

revoke all on function public.lookup_classroom_roster(text) from public;
grant execute on function public.lookup_classroom_roster(text) to anon, authenticated;

revoke all on function public.login_student_with_secret(text, uuid, text) from public;
grant execute on function public.login_student_with_secret(text, uuid, text) to anon, authenticated;

revoke all on function public.get_activity_questions(text, uuid, text) from public;
grant execute on function public.get_activity_questions(text, uuid, text) to anon, authenticated;

revoke all on function public.check_question_answer(uuid, text, integer, jsonb, text) from public;
grant execute on function public.check_question_answer(uuid, text, integer, jsonb, text) to anon, authenticated;

revoke all on function public.submit_activity_attempt(uuid, text, jsonb, integer, text) from public;
grant execute on function public.submit_activity_attempt(uuid, text, jsonb, integer, text) to anon, authenticated;

-- ---------- 13. Post-migration security verification ----------

do $$
declare
  v_table text;
  v_rel text;
begin
  for v_table in
    select column1 from (values
      ('teacher_classrooms'),
      ('classroom_code_rate_limits'),
      ('student_credentials'),
      ('activity_catalog'),
      ('activity_answer_keys'),
      ('activity_question_attempts')
    ) as t
  loop
    v_rel := 'public.' || v_table;
    if has_table_privilege('anon', v_rel, 'INSERT')
       or has_table_privilege('anon', v_rel, 'UPDATE')
       or has_table_privilege('anon', v_rel, 'DELETE')
       or has_table_privilege('anon', v_rel, 'TRUNCATE') then
      raise exception 'Phase 1 security check failed: anon has write privilege on %.', v_rel;
    end if;
    if v_table <> 'activity_catalog' and has_table_privilege('anon', v_rel, 'SELECT') then
      raise exception 'Phase 1 security check failed: anon can SELECT %.', v_rel;
    end if;
    if v_table in ('teacher_classrooms', 'classroom_code_rate_limits', 'student_credentials', 'activity_answer_keys')
       and has_table_privilege('authenticated', v_rel, 'SELECT') then
      raise exception 'Phase 1 security check failed: authenticated can SELECT sensitive table %.', v_rel;
    end if;
  end loop;

  if has_function_privilege('anon', 'public.save_progress(uuid, text, text, integer, integer, integer, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.save_progress(uuid, text, text, integer, integer, integer, text)', 'EXECUTE') then
    raise exception 'Phase 1 security check failed: save_progress must remain revoked.';
  end if;

  if has_function_privilege('authenticated', 'public.delete_student(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.update_student_review(uuid, text, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.delete_student_review(uuid)', 'EXECUTE') then
    raise exception 'Phase 1 security check failed: destructive delete/edit RPCs must be revoked.';
  end if;

  if (
    select count(*) from pg_class c
    where c.oid in (
      'public.teacher_classrooms'::regclass,
      'public.classroom_code_rate_limits'::regclass,
      'public.student_credentials'::regclass,
      'public.activity_catalog'::regclass,
      'public.activity_answer_keys'::regclass,
      'public.activity_question_attempts'::regclass
    ) and c.relrowsecurity
  ) <> 6 then
    raise exception 'Phase 1 security check failed: RLS is not enabled on all new tables.';
  end if;
end
$$;

commit;
