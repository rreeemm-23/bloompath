-- Least-privilege access and server-validated BloomPath operations (migration 20260404000001).
-- NOT EXECUTED. Run after 20260404000000_bloompath_schema.sql and review the policy replacement.

begin;

do $$
declare
  v_auto_enable regprocedure := to_regprocedure('public.rls_auto_enable()');
begin
  if v_auto_enable is not null then
    execute format(
      'revoke all on function %s from public, anon, authenticated',
      v_auto_enable
    );
  end if;
end
$$;

create or replace function public.is_student_owner(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1
    from public.students s
    where s.id = p_student_id
      and s.owner_id = auth.uid()
  )
$$;

create or replace function public.is_approved_teacher(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1
    from public.teacher_applications a
    where a.user_id = p_user_id
      and a.status = 'approved'
  )
$$;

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
        and s.is_active
        and (a.access_role = 'parent'
          or (a.access_role = 'teacher' and public.is_approved_teacher(auth.uid())))
    )
$$;

create or replace function public.can_manage_student(p_student_id uuid)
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
        and a.access_role = 'teacher'
        and s.is_active
        and public.is_approved_teacher(auth.uid())
    )
$$;

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1 from public.platform_admins a where a.user_id = auth.uid()
  )
$$;

create or replace function public.can_view_student(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select public.has_student_access(p_student_id)
$$;

create or replace function public.update_my_profile(p_full_name text)
returns public.profiles
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_profile public.profiles;
begin
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if p_full_name is null or length(trim(p_full_name)) not between 1 and 100 then
    raise exception 'Name must be between 1 and 100 characters.';
  end if;
  update public.profiles
  set full_name = trim(p_full_name)
  where id = auth.uid()
  returning * into v_profile;
  if not found then raise exception 'Account profile was not found.'; end if;
  return v_profile;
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
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teachers cannot create student profiles.';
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

create or replace function public.update_student(
  p_student_id uuid,
  p_name text,
  p_avatar text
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
    raise exception 'You do not have permission to update this student.';
  end if;
  if p_name is null or length(trim(p_name)) not between 1 and 100 then
    raise exception 'Student name must be between 1 and 100 characters.';
  end if;
  if p_avatar is null or length(trim(p_avatar)) not between 1 and 80 then
    raise exception 'Student avatar must be between 1 and 80 characters.';
  end if;
  update public.students
  set name = trim(p_name), avatar = trim(p_avatar)
  where id = p_student_id and is_active
  returning * into v_student;
  if not found then raise exception 'Active student was not found.'; end if;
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
  if not public.is_student_owner(p_student_id) then
    raise exception 'Only the student owner can archive this profile.';
  end if;
  update public.students set is_active = false where id = p_student_id and is_active;
  if not found then raise exception 'Active student was not found.'; end if;
  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and accepted_at is null;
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
  if not public.is_student_owner(p_student_id) then
    raise exception 'Only the student owner can restore this profile.';
  end if;
  update public.students set is_active = true where id = p_student_id and not is_active;
  if not found then raise exception 'Archived student was not found.'; end if;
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
  if not public.is_student_owner(p_student_id) then
    raise exception 'Only the student owner can remove an access assignment.';
  end if;
  delete from public.student_access
  where student_id = p_student_id and adult_id = p_adult_id;
  if not found then raise exception 'Access assignment was not found.'; end if;
  return true;
end
$$;

create or replace function public.apply_for_teacher()
returns public.teacher_applications
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_application public.teacher_applications;
begin
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if exists (
    select 1 from public.teacher_applications
    where user_id = auth.uid() and status = 'approved'
  ) then
    raise exception 'This account is already approved as a teacher.';
  end if;
  insert into public.teacher_applications (user_id, status, submitted_at, reviewed_at, reviewed_by, decision_note)
  values (auth.uid(), 'pending', now(), null, null, null)
  on conflict (user_id) do update
    set status = 'pending', submitted_at = now(), reviewed_at = null,
        reviewed_by = null, decision_note = null
  returning * into v_application;
  return v_application;
end
$$;

create or replace function public.get_teacher_application_status()
returns table(status text, submitted_at timestamptz, decision_note text)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select a.status, a.submitted_at, a.decision_note
  from public.teacher_applications a
  where a.user_id = auth.uid()
$$;

create or replace function public.list_teacher_applications()
returns table(user_id uuid, full_name text, email text, status text, submitted_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if not public.is_platform_admin() then raise exception 'Administrator permission is required.'; end if;
  return query
  select a.user_id, p.full_name, u.email::text, a.status, a.submitted_at
  from public.teacher_applications a
  join public.profiles p on p.id = a.user_id
  join auth.users u on u.id = a.user_id
  where a.status = 'pending'
  order by a.submitted_at;
end
$$;

create or replace function public.review_teacher_application(
  p_user_id uuid,
  p_decision text,
  p_decision_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if not public.is_platform_admin() then raise exception 'Administrator permission is required.'; end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'Decision must be approved or rejected.';
  end if;
  if p_decision = 'approved' and not exists (
    select 1 from auth.users u
    where u.id = p_user_id and u.email_confirmed_at is not null
  ) then
    raise exception 'The teacher email address must be confirmed before approval.';
  end if;
  update public.teacher_applications
  set status = p_decision,
      reviewed_at = now(),
      reviewed_by = auth.uid(),
      decision_note = nullif(left(trim(coalesce(p_decision_note, '')), 500), '')
  where user_id = p_user_id and status = 'pending';
  if not found then raise exception 'Pending teacher application was not found.'; end if;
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
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if not public.is_student_owner(p_student_id) then
    raise exception 'Only the student owner can create an invitation.';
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
  if not exists (select 1 from public.students s where s.id = p_student_id and s.is_active) then
    raise exception 'Active student was not found.';
  end if;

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
  if v_invite.access_role = 'teacher' and not public.is_approved_teacher(auth.uid()) then
    raise exception 'Teacher approval is required before accepting this invitation.';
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
    and public.is_student_owner(i.student_id);
  if not found then raise exception 'Active invitation was not found or cannot be revoked.'; end if;
  return true;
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
     and (
       not public.can_view_student(p_student_id)
       or not exists (
         select 1
         from public.student_practice_sessions s
         where s.student_id = p_student_id
           and s.launched_by = auth.uid()
           and s.token_hash = p_practice_token_hash
           and s.ended_at is null
           and s.expires_at > now()
       )
     ) then
    raise exception 'A valid student practice session or owner/approved-teacher permission is required.';
  end if;
  if not exists (select 1 from public.students s where s.id = p_student_id and s.is_active) then
    raise exception 'The student profile is not active.';
  end if;
  if p_activity_id not in (
    'find-the-letter', 'count-the-objects', 'match-the-shape', 'match-the-colour',
    'matching-pairs', 'what-comes-next', 'how-do-i-feel', 'what-do-i-need',
    'morning-routine', 'what-should-i-wear'
  ) then raise exception 'Unknown learning activity.'; end if;
  if p_category not in ('academics', 'recognition', 'memory', 'communication', 'living') then
    raise exception 'Unknown activity category.';
  end if;
  if (p_activity_id in ('find-the-letter', 'count-the-objects') and p_category <> 'academics')
     or (p_activity_id in ('match-the-shape', 'match-the-colour') and p_category <> 'recognition')
     or (p_activity_id in ('matching-pairs', 'what-comes-next') and p_category <> 'memory')
     or (p_activity_id in ('how-do-i-feel', 'what-do-i-need') and p_category <> 'communication')
     or (p_activity_id in ('morning-routine', 'what-should-i-wear') and p_category <> 'living') then
    raise exception 'Activity does not belong to the supplied category.';
  end if;
  if p_score is null or p_total is null or p_total <= 0 or p_score < 0 or p_score > p_total then
    raise exception 'Score must be an integer between zero and a positive total.';
  end if;
  if p_turns is not null and p_turns <= 0 then raise exception 'Turns must be a positive integer.'; end if;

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
  delete from public.student_practice_sessions
  where expires_at < now() - interval '1 day';
  v_expiry := now() + interval '4 hours';
  insert into public.student_practice_sessions (
    student_id, launched_by, token_hash, expires_at
  ) values (p_student_id, auth.uid(), p_token_hash, v_expiry);
  return v_expiry;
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
  if p_activity_id is not null and p_activity_id not in (
    'find-the-letter', 'count-the-objects', 'match-the-shape', 'match-the-colour',
    'matching-pairs', 'what-comes-next', 'how-do-i-feel', 'what-do-i-need',
    'morning-routine', 'what-should-i-wear'
  ) then raise exception 'Unknown learning activity.'; end if;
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

create or replace function public.heartbeat_learning_session(p_session_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  update public.learning_sessions
  set last_seen_at = now()
  where id = p_session_id
    and adult_id = auth.uid()
    and ended_at is null
    and public.can_view_student(student_id);
  if not found then raise exception 'Active learning session was not found.'; end if;
  return true;
end
$$;

create or replace function public.end_learning_session(p_session_id uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_duration integer;
begin
  update public.learning_sessions s
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), s.last_seen_at + interval '2 minutes') - s.started_at)))::integer
      )
  where s.id = p_session_id and s.adult_id = auth.uid() and s.ended_at is null
  returning s.duration_seconds into v_duration;
  if found then return v_duration; end if;

  select s.duration_seconds into v_duration
  from public.learning_sessions s
  where s.id = p_session_id and s.adult_id = auth.uid() and s.ended_at is not null;
  if not found then raise exception 'Learning session was not found.'; end if;
  return v_duration;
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
  perform 1
  from public.students s
  where s.id = p_student_id
    and s.owner_id = auth.uid()
    and s.is_active
  for update;
  if not found then
    raise exception 'Only the current owner can initiate a transfer.';
  end if;
  if p_recipient_email is null
     or length(trim(p_recipient_email)) > 320
     or trim(p_recipient_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'A valid receiving Teacher email is required.';
  end if;
  if exists (
    select 1 from auth.users u
    where u.id = auth.uid() and lower(u.email) = lower(trim(p_recipient_email))
  ) then raise exception 'Ownership cannot be transferred to the current owner.'; end if;
  if exists (
    select 1
    from auth.users u
    join public.teacher_applications a on a.user_id = u.id
    where lower(u.email) = lower(trim(p_recipient_email))
      and a.status = 'approved'
  ) then raise exception 'Ownership cannot be transferred to an approved teacher.'; end if;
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
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teachers cannot become student owners.';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid transfer code.';
  end if;

  select t.student_id into v_student_id
  from public.ownership_transfer_requests t
  where t.code_hash = p_code_hash
    and t.accepted_at is null
    and t.revoked_at is null
    and t.expires_at > now();
  if not found then raise exception 'Transfer request is invalid, expired, or already used.'; end if;

  perform 1 from public.students s where s.id = v_student_id for update;
  if not found then raise exception 'Student profile was not found.'; end if;

  select lower(u.email), u.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users u where u.id = auth.uid();

  select t.* into v_transfer
  from public.ownership_transfer_requests t
  where t.code_hash = p_code_hash
    and t.accepted_at is null
    and t.revoked_at is null
    and t.expires_at > now()
  for update;
  if not found then raise exception 'Transfer request is invalid, expired, or already used.'; end if;
  if v_email is null or v_email_confirmed_at is null or v_email <> lower(v_transfer.recipient_email) then
    raise exception 'This transfer is intended for a different email address.';
  end if;
  select s.owner_id into v_old_owner
  from public.students s
  where s.id = v_transfer.student_id
    and s.owner_id = v_transfer.initiated_by
    and s.is_active
  for update;
  if not found then
    raise exception 'The student is no longer active or owned by the initiating account.';
  end if;

  update public.students
  set owner_id = auth.uid(), is_active = true
  where id = v_transfer.student_id;
  delete from public.student_access
  where student_id = v_transfer.student_id;
  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = v_transfer.student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = v_transfer.student_id
    and id <> v_transfer.id
    and accepted_at is null
    and revoked_at is null;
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
    and t.revoked_at is null;
  if not found then raise exception 'Active transfer request was not found.'; end if;
  return true;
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
  if not exists (select 1 from public.profiles p where p.id = p_new_owner_id) then
    raise exception 'Receiving Teacher account was not found.';
  end if;
  if public.is_approved_teacher(p_new_owner_id) then
    raise exception 'An approved teacher cannot become a student owner.';
  end if;
  select s.owner_id into v_old_owner
  from public.students s where s.id = p_student_id for update;
  if not found then raise exception 'Student profile was not found.'; end if;
  if v_old_owner = p_new_owner_id then raise exception 'Student already belongs to that Teacher.'; end if;
  update public.students set owner_id = p_new_owner_id, is_active = true where id = p_student_id;
  delete from public.student_access
  where student_id = p_student_id;
  update public.invite_codes
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and redeemed_at is null;
  update public.ownership_transfer_requests
  set revoked_at = coalesce(revoked_at, now())
  where student_id = p_student_id and accepted_at is null;
  insert into public.student_ownership_audit (
    student_id, old_owner_id, new_owner_id, actor_id, event_type, reason
  ) values (
    p_student_id, v_old_owner, p_new_owner_id, auth.uid(), 'admin_recovery', trim(p_reason)
  );
  return true;
end
$$;

-- Replace all policies on only the five reported tables. The previously
-- supplied policy summary omitted names and exact predicates; this establishes
-- one reviewed, explicit policy set rather than leaving unknown permissive
-- policies alongside the new rules.
do $$
declare
  p record;
begin
  for p in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('profiles', 'students', 'student_access', 'progress', 'invite_codes')
  loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
end
$$;

alter table public.profiles enable row level security;
alter table public.students enable row level security;
alter table public.student_access enable row level security;
alter table public.progress enable row level security;
alter table public.invite_codes enable row level security;
alter table public.platform_admins enable row level security;
alter table public.teacher_applications enable row level security;
alter table public.ownership_transfer_requests enable row level security;
alter table public.student_ownership_audit enable row level security;
alter table public.learning_sessions enable row level security;
alter table public.student_practice_sessions enable row level security;

create policy bloompath_profiles_select_self on public.profiles
  for select to authenticated using (id = auth.uid());
create policy bloompath_profiles_update_self on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy bloompath_students_select_accessible on public.students
  for select to authenticated using (public.has_student_access(id));
create policy bloompath_student_access_select_related on public.student_access
  for select to authenticated using (adult_id = auth.uid() or public.is_student_owner(student_id));
create policy bloompath_progress_select_accessible on public.progress
  for select to authenticated using (public.can_view_student(student_id));
create policy bloompath_teacher_applications_select_self_or_admin on public.teacher_applications
  for select to authenticated using (user_id = auth.uid() or public.is_platform_admin());
create policy bloompath_learning_sessions_select_accessible on public.learning_sessions
  for select to authenticated using (public.can_view_student(student_id));
create policy bloompath_ownership_audit_select_related on public.student_ownership_audit
  for select to authenticated using (
    public.is_student_owner(student_id)
    or new_owner_id = auth.uid()
    or old_owner_id = auth.uid()
    or public.is_platform_admin()
  );
-- PostgreSQL grants apply to the shared authenticated role; these grants only
-- allow reading. Role distinctions are enforced by the row policies above.
revoke all privileges on table
  public.profiles, public.students, public.student_access, public.progress, public.invite_codes
  from public, anon, authenticated;
revoke all privileges on table
  public.platform_admins, public.teacher_applications, public.ownership_transfer_requests,
  public.student_ownership_audit, public.learning_sessions, public.student_practice_sessions
  from public, anon, authenticated;

grant select on public.profiles, public.students, public.student_access, public.progress to authenticated;
grant update (full_name) on public.profiles to authenticated;
grant select on public.teacher_applications, public.learning_sessions,
  public.student_ownership_audit to authenticated;

-- Keep the three established helper functions executable by authenticated
-- users and service_role, but never by anon or PUBLIC.
revoke all on function public.is_student_owner(uuid) from public, anon;
revoke all on function public.has_student_access(uuid) from public, anon;
revoke all on function public.can_manage_student(uuid) from public, anon;
grant execute on function public.is_student_owner(uuid) to authenticated, service_role;
grant execute on function public.has_student_access(uuid) to authenticated, service_role;
grant execute on function public.can_manage_student(uuid) to authenticated, service_role;

revoke all on function public.is_approved_teacher(uuid) from public, anon;
revoke all on function public.is_platform_admin() from public, anon;
revoke all on function public.can_view_student(uuid) from public, anon;
grant execute on function public.is_approved_teacher(uuid) to authenticated, service_role;
grant execute on function public.is_platform_admin() to authenticated, service_role;
grant execute on function public.can_view_student(uuid) to authenticated, service_role;

revoke all on function public.update_my_profile(text) from public, anon;
revoke all on function public.create_student(text, text) from public, anon;
revoke all on function public.update_student(uuid, text, text) from public, anon;
revoke all on function public.archive_student(uuid) from public, anon;
revoke all on function public.restore_student(uuid) from public, anon;
revoke all on function public.remove_student_access(uuid, uuid) from public, anon;
revoke all on function public.apply_for_teacher() from public, anon;
revoke all on function public.get_teacher_application_status() from public, anon;
revoke all on function public.list_teacher_applications() from public, anon;
revoke all on function public.review_teacher_application(uuid, text, text) from public, anon;
revoke all on function public.create_invitation(uuid, text, text, text, integer) from public, anon;
revoke all on function public.redeem_invitation(text) from public, anon;
revoke all on function public.revoke_invitation(uuid) from public, anon;
revoke all on function public.save_progress(uuid, text, text, integer, integer, integer, text) from public, anon;
revoke all on function public.start_student_practice(uuid, text) from public, anon;
revoke all on function public.start_learning_session(uuid, text) from public, anon;
revoke all on function public.heartbeat_learning_session(uuid) from public, anon;
revoke all on function public.end_learning_session(uuid) from public, anon;
revoke all on function public.request_ownership_transfer(uuid, text, text, integer) from public, anon;
revoke all on function public.accept_ownership_transfer(text) from public, anon;
revoke all on function public.cancel_ownership_transfer(uuid) from public, anon;
revoke all on function public.admin_recover_student(uuid, uuid, text) from public, anon;

grant execute on function public.update_my_profile(text) to authenticated;
grant execute on function public.create_student(text, text) to authenticated;
grant execute on function public.update_student(uuid, text, text) to authenticated;
grant execute on function public.archive_student(uuid) to authenticated;
grant execute on function public.restore_student(uuid) to authenticated;
grant execute on function public.remove_student_access(uuid, uuid) to authenticated;
grant execute on function public.apply_for_teacher() to authenticated;
grant execute on function public.get_teacher_application_status() to authenticated;
grant execute on function public.list_teacher_applications() to authenticated;
grant execute on function public.review_teacher_application(uuid, text, text) to authenticated;
grant execute on function public.create_invitation(uuid, text, text, text, integer) to authenticated;
grant execute on function public.redeem_invitation(text) to authenticated;
grant execute on function public.revoke_invitation(uuid) to authenticated;
grant execute on function public.save_progress(uuid, text, text, integer, integer, integer, text) to authenticated;
grant execute on function public.start_student_practice(uuid, text) to authenticated;
grant execute on function public.start_learning_session(uuid, text) to authenticated;
grant execute on function public.heartbeat_learning_session(uuid) to authenticated;
grant execute on function public.end_learning_session(uuid) to authenticated;
grant execute on function public.request_ownership_transfer(uuid, text, text, integer) to authenticated;
grant execute on function public.accept_ownership_transfer(text) to authenticated;
grant execute on function public.cancel_ownership_transfer(uuid) to authenticated;
grant execute on function public.admin_recover_student(uuid, uuid, text) to authenticated;

do $$
declare
  table_name text;
  relation_name text;
  readable_by_authenticated boolean;
begin
  for table_name in
    select column1 from (values
      ('profiles'), ('students'), ('student_access'), ('progress'), ('invite_codes'),
      ('platform_admins'), ('teacher_applications'), ('ownership_transfer_requests'),
      ('student_ownership_audit'), ('learning_sessions'), ('student_practice_sessions')
    ) as tables_to_check
  loop
    relation_name := 'public.' || table_name;
    if has_table_privilege('anon', relation_name, 'SELECT')
       or has_table_privilege('anon', relation_name, 'INSERT')
       or has_table_privilege('anon', relation_name, 'UPDATE')
       or has_table_privilege('anon', relation_name, 'DELETE')
       or has_table_privilege('anon', relation_name, 'TRUNCATE')
       or has_table_privilege('anon', relation_name, 'REFERENCES')
       or has_table_privilege('anon', relation_name, 'TRIGGER') then
      raise exception 'BloomPath least-privilege check failed: anon retains privileges on %.', relation_name;
    end if;

    readable_by_authenticated := table_name in (
      'profiles', 'students', 'student_access', 'progress',
      'teacher_applications', 'student_ownership_audit', 'learning_sessions'
    );
    if has_table_privilege('authenticated', relation_name, 'SELECT') <> readable_by_authenticated then
      raise exception 'BloomPath least-privilege check failed: unexpected authenticated SELECT on %.', relation_name;
    end if;
    if has_table_privilege('authenticated', relation_name, 'INSERT')
       or has_table_privilege('authenticated', relation_name, 'DELETE')
       or has_table_privilege('authenticated', relation_name, 'TRUNCATE')
       or has_table_privilege('authenticated', relation_name, 'REFERENCES')
       or has_table_privilege('authenticated', relation_name, 'TRIGGER') then
      raise exception 'BloomPath least-privilege check failed: authenticated retains a write or structural privilege on %.', relation_name;
    end if;
    if table_name <> 'profiles'
       and has_table_privilege('authenticated', relation_name, 'UPDATE') then
      raise exception 'BloomPath least-privilege check failed: authenticated retains table UPDATE on %.', relation_name;
    end if;
  end loop;

  if not has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'id', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'created_at', 'UPDATE') then
    raise exception 'BloomPath least-privilege check failed: profile updates must be limited to full_name.';
  end if;

  if (
    select count(*)
    from pg_class c
    where c.oid in (
      'public.profiles'::regclass, 'public.students'::regclass,
      'public.student_access'::regclass, 'public.progress'::regclass,
      'public.invite_codes'::regclass, 'public.platform_admins'::regclass,
      'public.teacher_applications'::regclass, 'public.ownership_transfer_requests'::regclass,
      'public.student_ownership_audit'::regclass, 'public.learning_sessions'::regclass,
      'public.student_practice_sessions'::regclass
    )
      and c.relrowsecurity
  ) <> 11 then
    raise exception 'BloomPath least-privilege check failed: RLS is not enabled on every application table.';
  end if;
end
$$;

commit;
