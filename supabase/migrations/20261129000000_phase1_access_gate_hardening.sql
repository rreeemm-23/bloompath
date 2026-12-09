
begin;

-- 1. Require teacher approval for owner access.
-- Block pending/rejected teacher applicants through both
-- teacher and parent access paths.

create or replace function public.has_student_access(
  p_student_id uuid
)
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
        join public.students s
          on s.id = a.student_id
        where a.student_id = p_student_id
          and a.adult_id = auth.uid()
          and (
            (a.access_role = 'parent' and s.is_active)
            or (
              a.access_role = 'teacher'
              and public.is_approved_teacher(auth.uid())
              and s.is_active
            )
          )
      )
    );
$$;

-- 2. Apply the same applicant restriction to direct
-- student_access SELECT queries.

drop policy if exists bloompath_student_access_select_related
  on public.student_access;

create policy bloompath_student_access_select_related
  on public.student_access
  for select
  to authenticated
  using (
    not exists (
      select 1
      from public.teacher_applications ta
      where ta.user_id = auth.uid()
        and ta.status in ('pending', 'rejected')
    )
    and (
      adult_id = auth.uid()
      or (
        public.is_student_owner(student_id)
        and public.is_approved_teacher(auth.uid())
      )
    )
  );

-- 3. Prevent authenticated users from querying
-- arbitrary teachers' active student counts.
-- Preserve the existing service_role grant.

revoke all on function
  public.teacher_active_student_count(uuid)
  from public, anon, authenticated;

commit;
