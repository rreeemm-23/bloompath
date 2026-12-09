-- Self-service teacher onboarding and a six-student classroom limit.
-- Forward-only; existing students, access links, and learning records are preserved.

begin;

alter table public.students
  add column if not exists desk_number smallint;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.students'::regclass
      and conname = 'students_desk_number_check'
  ) then
    alter table public.students
      add constraint students_desk_number_check
      check (desk_number between 1 and 6);
  end if;
end
$$;

with ranked_students as (
  select s.id,
         row_number() over (
           partition by s.owner_id
           order by s.is_active desc, s.created_at, s.id
         ) as seat_number
  from public.students s
)
update public.students s
set desk_number = ranked_students.seat_number::smallint
from ranked_students
where ranked_students.id = s.id
  and ranked_students.seat_number <= 6
  and s.desk_number is null;

create unique index if not exists students_owner_active_desk_unique_idx
  on public.students (owner_id, desk_number)
  where is_active and desk_number is not null;

create or replace function public.bloompath_handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.profiles (id, full_name)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'BloomPath account'
    )
  )
  on conflict (id) do nothing;

  if new.raw_user_meta_data ->> 'account_role' = 'teacher' then
    insert into public.teacher_applications (
      user_id, status, submitted_at, reviewed_at, reviewed_by, decision_note
    ) values (
      new.id, 'approved', now(), now(), null, 'Teacher access enabled at signup.'
    )
    on conflict (user_id) do nothing;
  end if;

  return new;
end
$$;

revoke all on function public.bloompath_handle_new_auth_user() from public, anon, authenticated;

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
declare
  v_student public.students;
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

  insert into public.students (owner_id, name, avatar, desk_number)
  values (auth.uid(), trim(p_name), trim(p_avatar), p_desk_number)
  returning * into v_student;
  return v_student;
end
$$;

revoke all on function public.create_student_at_desk(text, text, smallint) from public, anon;
grant execute on function public.create_student_at_desk(text, text, smallint) to authenticated;

create or replace function public.create_student(p_name text, p_avatar text default '🌱')
returns public.students
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_desk_number smallint;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Teacher access is required to create student profiles.';
  end if;

  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));
  select available_desk.desk_number into v_desk_number
  from generate_series(1, 6) as available_desk(desk_number)
  where not exists (
    select 1 from public.students s
    where s.owner_id = auth.uid()
      and s.is_active
      and s.desk_number = available_desk.desk_number
  )
  order by available_desk.desk_number
  limit 1;
  if v_desk_number is null then
    raise exception 'A classroom can have up to 6 active students.';
  end if;

  return public.create_student_at_desk(p_name, p_avatar, v_desk_number);
end
$$;

revoke all on function public.create_student(text, text) from public, anon;
grant execute on function public.create_student(text, text) to authenticated;

create or replace function public.restore_student(p_student_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_owner_id uuid;
  v_desk_number smallint;
  v_previous_desk_number smallint;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Teacher access is required to restore this student.';
  end if;

  select s.owner_id, s.desk_number into v_owner_id, v_previous_desk_number
  from public.students s
  where s.id = p_student_id and not s.is_active
  for update;
  if not found then raise exception 'Archived student was not found.'; end if;

  perform pg_advisory_xact_lock(hashtext(v_owner_id::text), hashtext('teacher-capacity'));
  if public.teacher_active_student_count(v_owner_id) >= 6 then
    raise exception 'This classroom already has six active students.';
  end if;
  if auth.uid() <> v_owner_id then
    perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('teacher-capacity'));
    if public.teacher_active_student_count(auth.uid()) >= 6 then
      raise exception 'A classroom can have up to 6 active students.';
    end if;
  end if;

  select available_desk.desk_number into v_desk_number
  from generate_series(1, 6) as available_desk(desk_number)
  where not exists (
    select 1 from public.students s
    where s.owner_id = v_owner_id
      and s.is_active
      and s.desk_number = available_desk.desk_number
  )
  order by case when available_desk.desk_number = v_previous_desk_number then 0 else 1 end,
           available_desk.desk_number
  limit 1;
  if v_desk_number is null then
    raise exception 'No classroom desk is available to restore this student.';
  end if;

  update public.students
  set is_active = true, desk_number = v_desk_number
  where id = p_student_id and not is_active;
  return true;
end
$$;

revoke all on function public.restore_student(uuid) from public, anon;
grant execute on function public.restore_student(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';
