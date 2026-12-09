begin;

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
    (
      v_student.owner_id = v_session.launched_by
      and public.is_approved_teacher(v_session.launched_by)
    )
    or exists (
      select 1
      from public.student_access a
      where a.student_id = v_student.id
        and a.adult_id = v_session.launched_by
        and (
          a.access_role = 'parent'
          or (
            a.access_role = 'teacher'
            and public.is_approved_teacher(v_session.launched_by)
          )
        )
    )
  );
end
$$;

revoke all on function public.is_valid_practice_session(uuid, text)
  from public, anon, authenticated;

commit;
