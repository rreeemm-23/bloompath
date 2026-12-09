-- Restrict teacher access to owned classrooms and create classroom learners atomically.
-- Existing students, parent links, reviews, invitations, and ownership records are preserved.
-- Parents retain read access to linked students' archived history.

begin;

create or replace function public.has_student_access(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select auth.uid() is not null
    and not exists (
      select 1
      from public.teacher_applications ta
      where ta.user_id = auth.uid()
        and ta.status in ('pending', 'rejected')
    )
    and (
      (
        public.is_student_owner(p_student_id)
        and public.is_approved_teacher(auth.uid())
      )
      or exists (
        select 1
        from public.student_access a
        where a.student_id = p_student_id
          and a.adult_id = auth.uid()
          and a.access_role = 'parent'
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
    and public.is_student_owner(p_student_id)
$$;

create or replace function public.teacher_active_student_count(p_teacher_id uuid)
returns integer
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select count(*)::integer
  from public.students s
  where s.owner_id = p_teacher_id
    and s.is_active
$$;

create or replace function public.bloompath_enforce_active_student_capacity()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_active_count integer;
  v_desk_number smallint;
begin
  if new.is_active then
    perform pg_advisory_xact_lock(hashtext(new.owner_id::text), hashtext('teacher-capacity'));
    select count(*)::integer into v_active_count
    from public.students s
    where s.owner_id = new.owner_id
      and s.is_active
      and s.id <> new.id;

    if v_active_count >= 6 then
      raise exception 'A classroom can have up to 6 active students.';
    end if;

    if tg_op = 'UPDATE' and new.owner_id is distinct from old.owner_id then
      select available_desk.desk_number::smallint into v_desk_number
      from generate_series(1, 6) as available_desk(desk_number)
      where not exists (
        select 1
        from public.students s
        where s.owner_id = new.owner_id
          and s.is_active
          and s.desk_number = available_desk.desk_number
          and s.id <> new.id
      )
      order by available_desk.desk_number
      limit 1;

      if v_desk_number is null then
        raise exception 'No classroom desk is available for this student transfer.';
      end if;
      new.desk_number := v_desk_number;
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.bloompath_enforce_active_student_capacity()
  from public, anon, authenticated;

drop trigger if exists bloompath_students_active_capacity on public.students;
create trigger bloompath_students_active_capacity
before insert or update of owner_id, is_active on public.students
for each row execute function public.bloompath_enforce_active_student_capacity();

drop policy if exists bloompath_student_access_select_related on public.student_access;
create policy bloompath_student_access_select_related on public.student_access
  for select to authenticated
  using (
    not exists (
      select 1
      from public.teacher_applications ta
      where ta.user_id = auth.uid()
        and ta.status in ('pending', 'rejected')
    )
    and (
      (
        adult_id = auth.uid()
        and access_role = 'parent'
      )
      or (
        public.is_student_owner(student_id)
        and public.is_approved_teacher(auth.uid())
      )
    )
  );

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

  if exists (
    select 1
    from public.teacher_applications ta
    where ta.user_id = v_session.launched_by
      and ta.status in ('pending', 'rejected')
  ) then
    return false;
  end if;

  if v_session.launch_source = 'classroom_code' then
    if not public.is_approved_teacher(v_session.launched_by)
       or v_student.owner_id <> v_session.launched_by then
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
    (
      v_student.owner_id = v_session.launched_by
      and public.is_approved_teacher(v_session.launched_by)
    )
    or exists (
      select 1
      from public.student_access a
      where a.student_id = v_student.id
        and a.adult_id = v_session.launched_by
        and a.access_role = 'parent'
    )
  );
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
      and s.owner_id = v_teacher_id
    order by s.name asc, s.created_at asc;
    return;
  end if;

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
    and s.owner_id = v_classroom.teacher_id;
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

create or replace function public.create_student_at_desk(
  p_name text,
  p_avatar text,
  p_desk_number smallint,
  p_secret_object text,
  p_difficulty text
)
returns public.students
language plpgsql
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_student public.students;
  v_object text;
  v_secret_hash text;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Teacher access is required to create student profiles.';
  end if;
  if p_desk_number is null or p_desk_number not between 1 and 6 then
    raise exception 'Choose one of the six classroom desks.';
  end if;
  if p_name is null or length(trim(p_name)) not between 1 and 100 then
    raise exception 'Student name must be between 1 and 100 characters.';
  end if;
  if p_avatar is null or length(trim(p_avatar)) not between 1 and 80 then
    raise exception 'Student avatar must be between 1 and 80 characters.';
  end if;
  if p_difficulty is null or p_difficulty not in ('easy', 'medium', 'hard') then
    raise exception 'Difficulty must be easy, medium, or hard.';
  end if;

  v_object := lower(trim(coalesce(p_secret_object, '')));
  if v_object not in (
    'apple', 'star', 'butterfly', 'sun', 'book', 'cat',
    'ball', 'flower', 'fish', 'tree', 'moon', 'heart'
  ) then
    raise exception 'Choose a valid secret object.';
  end if;

  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));
  if public.teacher_active_student_count(auth.uid()) >= 6 then
    raise exception 'A classroom can have up to 6 active students.';
  end if;
  if exists (
    select 1 from public.students s
    where s.owner_id = auth.uid()
      and s.is_active
      and s.desk_number = p_desk_number
  ) then
    raise exception 'That classroom desk is already occupied.';
  end if;

  insert into public.students (owner_id, name, avatar, desk_number, difficulty)
  values (auth.uid(), trim(p_name), trim(p_avatar), p_desk_number, p_difficulty)
  returning * into v_student;

  v_secret_hash := extensions.crypt(
    'bloompath-secret:' || v_student.id::text || ':' || v_object,
    extensions.gen_salt('bf', 10)
  );
  insert into public.student_credentials (
    student_id, secret_object_hash, consecutive_failures, cooldown_until, updated_at
  ) values (
    v_student.id, v_secret_hash, 0, null, now()
  );

  return v_student;
end
$$;

create or replace function public.create_student_at_desk(
  p_name text,
  p_avatar text,
  p_desk_number smallint
)
returns public.students
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  return public.create_student_at_desk(p_name, p_avatar, p_desk_number, 'apple', 'medium');
end
$$;

revoke all on function public.create_student_at_desk(text, text, smallint, text, text) from public, anon;
grant execute on function public.create_student_at_desk(text, text, smallint, text, text) to authenticated;
revoke all on function public.create_student_at_desk(text, text, smallint) from public, anon, authenticated;
revoke all on function public.create_student(text, text) from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
