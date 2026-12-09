-- Teacher-managed student records, parent read-only access, teacher reviews,
-- and capability-scoped student practice after the adult signs out.
-- NOT EXECUTED. Apply only after reviewing against the target project's schema.

begin;

create table public.student_reviews (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  teacher_id uuid not null references public.profiles(id) on delete cascade,
  review_type text not null check (review_type in ('review', 'observation', 'feedback')),
  content text not null check (length(trim(content)) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index student_reviews_student_created_idx
  on public.student_reviews (student_id, created_at desc);
create index student_reviews_teacher_created_idx
  on public.student_reviews (teacher_id, created_at desc);

alter table public.student_reviews enable row level security;

create or replace function public.has_student_access(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select public.is_student_owner(p_student_id)
    or exists (
      select 1
      from public.student_access a
      join public.students s on s.id = a.student_id
      where a.student_id = p_student_id
        and a.adult_id = auth.uid()
        and (
          (a.access_role = 'parent' and s.is_active)
          or (a.access_role = 'teacher' and public.is_approved_teacher(auth.uid()))
        )
    )
$$;

create or replace function public.can_manage_student(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select public.is_approved_teacher(auth.uid())
    and (
      public.is_student_owner(p_student_id)
      or exists (
        select 1
        from public.student_access a
        where a.student_id = p_student_id
          and a.adult_id = auth.uid()
          and a.access_role = 'teacher'
      )
    )
$$;

create or replace function public.get_student_learning_time_summary(p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_summary jsonb;
begin
  if auth.uid() is null or not public.can_view_student(p_student_id) then
    raise exception 'You do not have permission to view this Student learning time.';
  end if;

  select jsonb_build_object(
    'total_seconds', coalesce(sum(activity_totals.duration_seconds), 0),
    'activities', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'activity_id', activity_totals.activity_id,
          'duration_seconds', activity_totals.duration_seconds
        ) order by activity_totals.activity_id
      ),
      '[]'::jsonb
    )
  )
  into v_summary
  from (
    select
      ls.activity_id,
      sum(coalesce(
        ls.duration_seconds,
        greatest(
          0,
          floor(extract(epoch from (
            least(now(), ls.last_seen_at + interval '2 minutes') - ls.started_at
          )))::integer
        )
      )) as duration_seconds
    from public.learning_sessions ls
    where ls.student_id = p_student_id
    group by ls.activity_id
  ) activity_totals;

  return v_summary;
end
$$;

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
  insert into public.students (owner_id, name, avatar)
  values (auth.uid(), trim(p_name), trim(p_avatar))
  returning * into v_student;
  return v_student;
end
$$;

create or replace function public.archive_student(p_student_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to archive this student.';
  end if;
  update public.students set is_active = false where id = p_student_id and is_active;
  if not found then raise exception 'Active student was not found.'; end if;
  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and accepted_at is null;
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now())
  where student_id = p_student_id and ended_at is null;
  return true;
end
$$;

create or replace function public.restore_student(p_student_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to restore this student.';
  end if;
  update public.students set is_active = true where id = p_student_id and not is_active;
  if not found then raise exception 'Archived student was not found.'; end if;
  return true;
end
$$;

create or replace function public.delete_student(p_student_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  perform 1
  from public.students s
  where s.id = p_student_id and public.can_manage_student(s.id)
  for update;
  if not found then
    raise exception 'Approved teacher permission is required to delete this student.';
  end if;

  delete from public.student_practice_sessions where student_id = p_student_id;
  delete from public.learning_sessions where student_id = p_student_id;
  delete from public.progress where student_id = p_student_id;
  delete from public.student_reviews where student_id = p_student_id;
  delete from public.student_access where student_id = p_student_id;
  delete from public.invite_codes where student_id = p_student_id;
  delete from public.ownership_transfer_requests where student_id = p_student_id;
  delete from public.students where id = p_student_id;
  if not found then raise exception 'Student profile was not found.'; end if;
  return true;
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
  return true;
end
$$;

create or replace function public.create_invitation(
  p_student_id uuid,
  p_access_role text,
  p_recipient_email text,
  p_code_hash text,
  p_expires_in_hours integer default 168
)
returns table(invitation_id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_id uuid;
  v_expires_at timestamptz;
begin
  if auth.uid() is null or not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to invite a Parent or Teacher.';
  end if;
  if p_access_role is null or p_access_role not in ('parent', 'teacher') then
    raise exception 'Invalid access role.';
  end if;
  if p_recipient_email is null
     or length(trim(p_recipient_email)) > 320
     or trim(p_recipient_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'A valid recipient email is required.';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid invitation code hash.';
  end if;
  if p_expires_in_hours is null or p_expires_in_hours not between 1 and 336 then
    raise exception 'Invitation expiry must be between 1 hour and 14 days.';
  end if;
  if not exists (
    select 1 from public.students s where s.id = p_student_id and s.is_active
  ) then raise exception 'Active student was not found.'; end if;
  if p_access_role = 'teacher' and not exists (
    select 1
    from auth.users u
    join public.teacher_applications a on a.user_id = u.id and a.status = 'approved'
    where lower(u.email) = lower(trim(p_recipient_email))
  ) then
    raise exception 'The invited teacher account must be approved before assignment.';
  end if;

  v_expires_at := now() + make_interval(hours => p_expires_in_hours);
  insert into public.invite_codes (
    student_id, created_by, code_hash, expires_at, access_role, recipient_email
  )
  values (
    p_student_id, auth.uid(), p_code_hash, v_expires_at,
    p_access_role, lower(trim(p_recipient_email))
  )
  returning id into v_id;
  return query select v_id, v_expires_at;
end
$$;

create or replace function public.revoke_invitation(p_invitation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  update public.invite_codes i
  set revoked_at = coalesce(i.revoked_at, now())
  where i.id = p_invitation_id
    and i.redeemed_at is null
    and public.can_manage_student(i.student_id);
  if not found then raise exception 'Active invitation was not found or cannot be revoked.'; end if;
  return true;
end
$$;

create or replace function public.request_ownership_transfer(
  p_student_id uuid,
  p_recipient_email text,
  p_code_hash text,
  p_expires_in_hours integer default 72
)
returns table(transfer_id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_id uuid;
  v_expires timestamptz;
begin
  if not public.is_approved_teacher(auth.uid()) then
    raise exception 'Only an approved teacher can transfer student ownership.';
  end if;
  perform 1
  from public.students s
  where s.id = p_student_id and s.owner_id = auth.uid() and s.is_active
  for update;
  if not found then raise exception 'Only the current teacher owner can initiate a transfer.'; end if;
  if p_recipient_email is null
     or length(trim(p_recipient_email)) > 320
     or trim(p_recipient_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'A valid receiving teacher email is required.';
  end if;
  if exists (
    select 1 from auth.users u
    where u.id = auth.uid() and lower(u.email) = lower(trim(p_recipient_email))
  ) then raise exception 'Ownership cannot be transferred to the current teacher.'; end if;
  if not exists (
    select 1
    from auth.users u
    join public.teacher_applications a on a.user_id = u.id and a.status = 'approved'
    where lower(u.email) = lower(trim(p_recipient_email))
  ) then raise exception 'Ownership can only be transferred to another approved teacher.'; end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid transfer code hash.';
  end if;
  if p_expires_in_hours is null or p_expires_in_hours not between 1 and 168 then
    raise exception 'Transfer expiry must be between 1 hour and 7 days.';
  end if;

  update public.ownership_transfer_requests
  set revoked_at = now()
  where student_id = p_student_id and accepted_at is null and revoked_at is null;
  v_expires := now() + make_interval(hours => p_expires_in_hours);
  insert into public.ownership_transfer_requests (
    student_id, initiated_by, recipient_email, code_hash, expires_at
  ) values (
    p_student_id, auth.uid(), lower(trim(p_recipient_email)), p_code_hash, v_expires
  ) returning id into v_id;
  return query select v_id, v_expires;
end
$$;

create or replace function public.cancel_ownership_transfer(p_transfer_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  update public.ownership_transfer_requests t
  set revoked_at = coalesce(t.revoked_at, now())
  where t.id = p_transfer_id
    and t.initiated_by = auth.uid()
    and t.accepted_at is null
    and t.revoked_at is null
    and public.can_manage_student(t.student_id);
  if not found then raise exception 'Active teacher transfer request was not found.'; end if;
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

  update public.students set owner_id = auth.uid() where id = v_transfer.student_id;
  delete from public.student_access where student_id = v_transfer.student_id;
  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = v_transfer.student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = v_transfer.student_id
    and id <> v_transfer.id and accepted_at is null and revoked_at is null;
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
  update public.students set owner_id = p_new_owner_id, is_active = true where id = p_student_id;
  delete from public.student_access where student_id = p_student_id;
  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and accepted_at is null;
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now())
  where student_id = p_student_id and ended_at is null;
  insert into public.student_ownership_audit (
    student_id, old_owner_id, new_owner_id, actor_id, event_type, reason
  ) values (
    p_student_id, v_old_owner, p_new_owner_id, auth.uid(), 'admin_recovery', trim(p_reason)
  );
  return true;
end
$$;

create or replace function public.start_student_practice(
  p_student_id uuid,
  p_token_hash text
)
returns timestamptz
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_expiry timestamptz;
begin
  if auth.uid() is null or not public.can_view_student(p_student_id) then
    raise exception 'You do not have access to this student.';
  end if;
  if not exists (select 1 from public.students s where s.id = p_student_id and s.is_active) then
    raise exception 'The student profile is not active.';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid practice-session token.';
  end if;

  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('student-practice'));
  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now())
  where launched_by = auth.uid() and ended_at is null;
  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where adult_id = auth.uid() and ended_at is null;
  delete from public.student_practice_sessions
  where expires_at < now() - interval '1 day';
  v_expiry := now() + interval '4 hours';
  insert into public.student_practice_sessions (
    student_id, launched_by, token_hash, expires_at
  ) values (p_student_id, auth.uid(), p_token_hash, v_expiry);
  return v_expiry;
end
$$;

create or replace function public.get_student_practice_profile(
  p_student_id uuid,
  p_practice_token_hash text
)
returns table(id uuid, name text, avatar text)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select s.id, s.name, s.avatar
  from public.students s
  join public.student_practice_sessions ps
    on ps.student_id = s.id
   and ps.token_hash = p_practice_token_hash
   and ps.ended_at is null
   and ps.expires_at > now()
  where s.id = p_student_id and s.is_active
    and p_practice_token_hash ~ '^[0-9a-f]{64}$'
$$;

create or replace function public.get_student_practice_progress(
  p_student_id uuid,
  p_practice_token_hash text
)
returns table(
  activity_id text,
  category text,
  score integer,
  total integer,
  attempts integer,
  completed_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select p.activity_id, p.category, p.score, p.total, p.attempts, p.completed_at
  from public.progress p
  where p.student_id = p_student_id
    and p_practice_token_hash ~ '^[0-9a-f]{64}$'
    and exists (
      select 1 from public.students s
      join public.student_practice_sessions ps on ps.student_id = s.id
      where s.id = p_student_id and s.is_active
        and ps.token_hash = p_practice_token_hash
        and ps.ended_at is null and ps.expires_at > now()
    )
  order by p.completed_at desc
$$;

create or replace function public.end_student_practice(
  p_student_id uuid,
  p_practice_token_hash text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_launched_by uuid;
begin
  update public.student_practice_sessions
  set ended_at = now()
  where student_id = p_student_id
    and token_hash = p_practice_token_hash
    and ended_at is null;
  if not found then raise exception 'Active student practice session was not found.'; end if;
  select launched_by into v_launched_by
  from public.student_practice_sessions
  where student_id = p_student_id and token_hash = p_practice_token_hash;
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

create or replace function public.start_student_learning_session(
  p_student_id uuid,
  p_activity_id text,
  p_practice_token_hash text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_session_id uuid;
  v_launched_by uuid;
begin
  select ps.launched_by into v_launched_by
  from public.student_practice_sessions ps
  join public.students s on s.id = ps.student_id
  where ps.student_id = p_student_id
    and ps.token_hash = p_practice_token_hash
    and ps.ended_at is null
    and ps.expires_at > now()
    and s.is_active;
  if not found then raise exception 'Active student practice session was not found.'; end if;
  if p_activity_id is not null and p_activity_id not in (
    'find-the-letter', 'count-the-objects', 'match-the-shape', 'match-the-colour',
    'matching-pairs', 'what-comes-next', 'how-do-i-feel', 'what-do-i-need',
    'morning-routine', 'what-should-i-wear', 'typing-garden'
  ) then raise exception 'Unknown learning activity.'; end if;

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

create or replace function public.heartbeat_student_learning_session(
  p_session_id uuid,
  p_practice_token_hash text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  update public.learning_sessions ls
  set last_seen_at = now()
  where ls.id = p_session_id
    and ls.ended_at is null
    and exists (
      select 1
      from public.student_practice_sessions ps
      join public.students s on s.id = ps.student_id
      where ps.student_id = ls.student_id
        and ps.launched_by = ls.adult_id
        and ps.token_hash = p_practice_token_hash
        and ps.ended_at is null
        and ps.expires_at > now()
        and s.is_active
    );
  if not found then raise exception 'Active student learning session was not found.'; end if;
  return true;
end
$$;

create or replace function public.end_student_learning_session(
  p_session_id uuid,
  p_practice_token_hash text
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_duration integer;
begin
  update public.learning_sessions ls
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), ls.last_seen_at + interval '2 minutes') - ls.started_at)))::integer
      )
  where ls.id = p_session_id
    and ls.ended_at is null
    and exists (
      select 1
      from public.student_practice_sessions ps
      where ps.student_id = ls.student_id
        and ps.launched_by = ls.adult_id
        and ps.token_hash = p_practice_token_hash
    )
  returning ls.duration_seconds into v_duration;
  if found then return v_duration; end if;

  select ls.duration_seconds into v_duration
  from public.learning_sessions ls
  where ls.id = p_session_id
    and exists (
      select 1
      from public.student_practice_sessions ps
      where ps.student_id = ls.student_id
        and ps.launched_by = ls.adult_id
        and ps.token_hash = p_practice_token_hash
    );
  if not found then raise exception 'Student learning session was not found.'; end if;
  return v_duration;
end
$$;

create or replace function public.save_progress(
  p_student_id uuid,
  p_activity_id text,
  p_category text,
  p_score integer,
  p_total integer,
  p_turns integer default null,
  p_practice_token_hash text default null
)
returns public.progress
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_attempts integer;
  v_result public.progress;
begin
  if not public.can_manage_student(p_student_id)
     and not exists (
       select 1
       from public.student_practice_sessions s
       where s.student_id = p_student_id
         and s.token_hash = p_practice_token_hash
         and s.ended_at is null
         and s.expires_at > now()
     ) then
    raise exception 'Approved teacher permission or a valid student practice session is required.';
  end if;
  if not exists (select 1 from public.students s where s.id = p_student_id and s.is_active) then
    raise exception 'The student profile is not active.';
  end if;
  if p_activity_id not in (
    'find-the-letter', 'count-the-objects', 'match-the-shape', 'match-the-colour',
    'matching-pairs', 'what-comes-next', 'how-do-i-feel', 'what-do-i-need',
    'morning-routine', 'what-should-i-wear', 'typing-garden'
  ) then raise exception 'Unknown learning activity.'; end if;
  if p_category not in ('academics', 'recognition', 'memory', 'communication', 'living') then
    raise exception 'Unknown activity category.';
  end if;
  if (p_activity_id in ('find-the-letter', 'count-the-objects', 'typing-garden') and p_category <> 'academics')
     or (p_activity_id in ('match-the-shape', 'match-the-colour') and p_category <> 'recognition')
     or (p_activity_id in ('matching-pairs', 'what-comes-next') and p_category <> 'memory')
     or (p_activity_id in ('how-do-i-feel', 'what-do-i-need') and p_category <> 'communication')
     or (p_activity_id in ('morning-routine', 'what-should-i-wear') and p_category <> 'living') then
    raise exception 'Activity does not belong to the supplied category.';
  end if;
  if p_score is null or p_total is null or p_total <= 0 or p_score < 0 or p_score > p_total then
    raise exception 'Score must be an integer between zero and a positive total.';
  end if;
  if p_turns is not null and p_turns <= 0 then raise exception 'Turns must be positive.'; end if;

  perform pg_advisory_xact_lock(hashtext(p_student_id::text), hashtext(p_activity_id));
  select coalesce(max(p.attempts), 0) + 1 into v_attempts
  from public.progress p
  where p.student_id = p_student_id and p.activity_id = p_activity_id;
  insert into public.progress (
    student_id, activity_id, category, score, total, turns, attempts, completed_at
  )
  values (
    p_student_id, p_activity_id, p_category, p_score, p_total, p_turns, v_attempts, now()
  )
  returning * into v_result;
  return v_result;
end
$$;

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
  insert into public.student_reviews (student_id, teacher_id, review_type, content)
  values (p_student_id, auth.uid(), p_review_type, trim(p_content))
  returning * into v_review;
  return v_review;
end
$$;

create or replace function public.update_student_review(
  p_review_id uuid,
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
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teacher permission is required.';
  end if;
  if p_review_type is null or p_review_type not in ('review', 'observation', 'feedback') then
    raise exception 'Choose a valid review type.';
  end if;
  if p_content is null or length(trim(p_content)) not between 1 and 4000 then
    raise exception 'Review text must be between 1 and 4000 characters.';
  end if;
  update public.student_reviews r
  set review_type = p_review_type, content = trim(p_content), updated_at = now()
  where r.id = p_review_id and public.can_manage_student(r.student_id)
  returning * into v_review;
  if not found then raise exception 'Review was not found or cannot be edited.'; end if;
  return v_review;
end
$$;

create or replace function public.delete_student_review(p_review_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teacher permission is required.';
  end if;
  delete from public.student_reviews r
  where r.id = p_review_id and public.can_manage_student(r.student_id);
  if not found then raise exception 'Review was not found or cannot be deleted.'; end if;
  return true;
end
$$;

drop policy if exists bloompath_student_access_select_related on public.student_access;
create policy bloompath_student_access_select_related on public.student_access
  for select to authenticated
  using (
    adult_id = auth.uid()
    or (public.is_student_owner(student_id) and public.is_approved_teacher(auth.uid()))
  );

create policy bloompath_student_reviews_select_accessible on public.student_reviews
  for select to authenticated using (public.can_view_student(student_id));

revoke all privileges on table public.student_reviews from public, anon, authenticated;
grant select on public.student_reviews to authenticated;

revoke all on function public.can_manage_student(uuid) from public, anon;
grant execute on function public.can_manage_student(uuid) to authenticated, service_role;
revoke all on function public.has_student_access(uuid) from public, anon;
grant execute on function public.has_student_access(uuid) to authenticated, service_role;
revoke all on function public.get_student_learning_time_summary(uuid) from public, anon;
grant execute on function public.get_student_learning_time_summary(uuid) to authenticated;

revoke all on function public.create_student(text, text) from public, anon;
revoke all on function public.archive_student(uuid) from public, anon;
revoke all on function public.restore_student(uuid) from public, anon;
revoke all on function public.delete_student(uuid) from public, anon;
revoke all on function public.remove_student_access(uuid, uuid) from public, anon;
revoke all on function public.create_invitation(uuid, text, text, text, integer) from public, anon;
revoke all on function public.revoke_invitation(uuid) from public, anon;
revoke all on function public.request_ownership_transfer(uuid, text, text, integer) from public, anon;
revoke all on function public.cancel_ownership_transfer(uuid) from public, anon;
revoke all on function public.accept_ownership_transfer(text) from public, anon;
revoke all on function public.admin_recover_student(uuid, uuid, text) from public, anon;
revoke all on function public.start_student_practice(uuid, text) from public, anon;
revoke all on function public.get_student_practice_profile(uuid, text) from public, authenticated;
revoke all on function public.get_student_practice_progress(uuid, text) from public, authenticated;
revoke all on function public.end_student_practice(uuid, text) from public, authenticated;
revoke all on function public.start_student_learning_session(uuid, text, text) from public, authenticated;
revoke all on function public.heartbeat_student_learning_session(uuid, text) from public, authenticated;
revoke all on function public.end_student_learning_session(uuid, text) from public, authenticated;
revoke all on function public.save_progress(uuid, text, text, integer, integer, integer, text) from public, anon;
revoke all on function public.create_student_review(uuid, text, text) from public, anon;
revoke all on function public.update_student_review(uuid, text, text) from public, anon;
revoke all on function public.delete_student_review(uuid) from public, anon;

grant execute on function public.create_student(text, text) to authenticated;
grant execute on function public.archive_student(uuid) to authenticated;
grant execute on function public.restore_student(uuid) to authenticated;
grant execute on function public.delete_student(uuid) to authenticated;
grant execute on function public.remove_student_access(uuid, uuid) to authenticated;
grant execute on function public.create_invitation(uuid, text, text, text, integer) to authenticated;
grant execute on function public.revoke_invitation(uuid) to authenticated;
grant execute on function public.request_ownership_transfer(uuid, text, text, integer) to authenticated;
grant execute on function public.cancel_ownership_transfer(uuid) to authenticated;
grant execute on function public.accept_ownership_transfer(text) to authenticated;
grant execute on function public.admin_recover_student(uuid, uuid, text) to authenticated;
grant execute on function public.start_student_practice(uuid, text) to authenticated;
grant execute on function public.get_student_practice_profile(uuid, text) to anon, authenticated;
grant execute on function public.get_student_practice_progress(uuid, text) to anon, authenticated;
grant execute on function public.end_student_practice(uuid, text) to anon, authenticated;
grant execute on function public.start_student_learning_session(uuid, text, text) to anon, authenticated;
grant execute on function public.heartbeat_student_learning_session(uuid, text) to anon, authenticated;
grant execute on function public.end_student_learning_session(uuid, text) to anon, authenticated;
grant execute on function public.save_progress(uuid, text, text, integer, integer, integer, text) to anon, authenticated;
grant execute on function public.create_student_review(uuid, text, text) to authenticated;
grant execute on function public.update_student_review(uuid, text, text) to authenticated;
grant execute on function public.delete_student_review(uuid) to authenticated;

commit;
