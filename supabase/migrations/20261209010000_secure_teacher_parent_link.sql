-- Allow the trusted parent-account Edge Function to link a newly created parent.
-- The teacher must still own the active student at the moment the link is written.

begin;

create or replace function public.create_parent_student_link(
  p_teacher_id uuid,
  p_student_id uuid,
  p_parent_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_owner_id uuid;
  v_is_active boolean;
begin
  if p_teacher_id is null or p_student_id is null or p_parent_id is null
     or not public.is_approved_teacher(p_teacher_id) then
    raise exception 'An approved teacher and valid account identifiers are required.';
  end if;

  select s.owner_id, s.is_active
    into v_owner_id, v_is_active
  from public.students s
  where s.id = p_student_id
  for update;

  if not found or v_owner_id <> p_teacher_id or not v_is_active then
    raise exception 'The teacher must own the active student to create a parent link.';
  end if;

  if not exists (
    select 1
    from public.profiles p
    where p.id = p_parent_id
      and p.account_role = 'parent'
  ) then
    raise exception 'The account must have the parent role.';
  end if;

  if not exists (
    select 1
    from public.student_access a
    where a.adult_id = p_parent_id
      and a.student_id = p_student_id
      and a.access_role = 'parent'
  ) then
    insert into public.student_access (adult_id, student_id, access_role)
    values (p_parent_id, p_student_id, 'parent');
  end if;

  return true;
end
$$;

revoke all on function public.create_parent_student_link(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.create_parent_student_link(uuid, uuid, uuid)
  to service_role;

notify pgrst, 'reload schema';

commit;
