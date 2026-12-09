begin;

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
  v_student public.students;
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

  select s.* into v_student
  from public.students s
  where s.id = p_student_id and s.is_active
  for update;
  if not found then raise exception 'Active student was not found.'; end if;
  if not public.can_manage_student(p_student_id) then
    raise exception 'Approved teacher permission is required to invite a Parent or Teacher.';
  end if;

  if p_access_role = 'teacher' and not exists (
    select 1
    from auth.users u
    join public.teacher_applications a on a.user_id = u.id and a.status = 'approved'
    where lower(u.email) = lower(trim(p_recipient_email))
  ) then
    raise exception 'The invited teacher account must be approved before assignment.';
  end if;

  v_expires_at := clock_timestamp() + make_interval(hours => p_expires_in_hours);
  insert into public.invite_codes (
    student_id, created_by, code_hash, expires_at, access_role, recipient_email
  )
  values (
    p_student_id, auth.uid(), p_code_hash, v_expires_at, p_access_role,
    lower(trim(p_recipient_email))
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
  v_invitation_id uuid;
  v_student_id uuid;
  v_student public.students;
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

  select i.id, i.student_id
  into v_invitation_id, v_student_id
  from public.invite_codes i
  where i.code_hash = p_code_hash
    and i.redeemed_at is null
    and i.revoked_at is null
    and i.expires_at > clock_timestamp();
  if not found then raise exception 'Invitation is invalid, expired, or already used.'; end if;

  -- Student first, then invitation: ownership transfers use the same student lock.
  select s.* into v_student
  from public.students s
  where s.id = v_student_id and s.is_active
  for update;
  if not found then raise exception 'The student profile is no longer active.'; end if;

  select i.* into v_invite
  from public.invite_codes i
  where i.id = v_invitation_id and i.code_hash = p_code_hash
  for update;
  if not found
     or v_invite.redeemed_at is not null
     or v_invite.revoked_at is not null
     or v_invite.expires_at <= clock_timestamp() then
    raise exception 'Invitation is invalid, expired, or already used.';
  end if;

  select lower(u.email), u.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users u
  where u.id = auth.uid()
  for share;
  if v_email is null or v_email_confirmed_at is null then
    raise exception 'A confirmed Parent or Teacher email address is required.';
  end if;
  if v_invite.recipient_email is null or v_email <> lower(v_invite.recipient_email) then
    raise exception 'This invitation was created for a different email address.';
  end if;
  if exists (
    select 1
    from public.teacher_applications ta
    where ta.user_id = auth.uid()
      and ta.status in ('pending', 'rejected')
  ) then
    raise exception 'Pending or rejected teacher applicants cannot redeem student invitations.';
  end if;

  if v_invite.access_role = 'teacher' then
    if not public.is_approved_teacher(auth.uid()) then
      raise exception 'Teacher approval is required before accepting this invitation.';
    end if;
    perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));

    if v_invite.expires_at <= clock_timestamp()
       or v_invite.redeemed_at is not null
       or v_invite.revoked_at is not null
       or not exists (
         select 1 from public.students s
         where s.id = v_student_id and s.is_active
       )
       or not public.is_approved_teacher(auth.uid())
       or exists (
         select 1
         from public.teacher_applications ta
         where ta.user_id = auth.uid()
           and ta.status in ('pending', 'rejected')
       ) then
      raise exception 'Invitation or teacher access is no longer valid.';
    end if;

    select exists (
      select 1 from public.students s
      where s.id = v_student_id and s.owner_id = auth.uid()
    ) or exists (
      select 1 from public.student_access a
      where a.student_id = v_student_id
        and a.adult_id = auth.uid()
        and a.access_role = 'teacher'
    ) into v_already_counts;
    if not v_already_counts and public.teacher_active_student_count(auth.uid()) >= 8 then
      raise exception 'Teachers can manage up to 8 active students at a time.';
    end if;
  end if;

  select a.* into v_access
  from public.student_access a
  where a.adult_id = auth.uid() and a.student_id = v_student_id
  for update;
  if found and v_access.access_role <> v_invite.access_role then
    raise exception 'This account already has a different access assignment for this student.';
  elsif not found then
    insert into public.student_access (adult_id, student_id, access_role)
    values (auth.uid(), v_student_id, v_invite.access_role)
    returning * into v_access;
  end if;

  update public.invite_codes
  set redeemed_by = auth.uid(), redeemed_at = clock_timestamp()
  where id = v_invitation_id
    and redeemed_at is null
    and revoked_at is null
    and expires_at > clock_timestamp();
  if not found then raise exception 'Invitation is invalid, expired, or already used.'; end if;
  return v_access;
end
$$;

revoke all on function public.create_invitation(uuid, text, text, text, integer)
  from public, anon;
grant execute on function public.create_invitation(uuid, text, text, text, integer)
  to authenticated;

revoke all on function public.redeem_invitation(text)
  from public, anon;
grant execute on function public.redeem_invitation(text)
  to authenticated;

commit;
