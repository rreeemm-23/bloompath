-- Persist the adult role on the RLS-protected profile and backfill teacher access.
-- Existing student, progress, parent-link, review, and message records are unchanged.

begin;

alter table public.profiles
  add column if not exists account_role text;

update public.profiles p
set account_role = case
  when u.raw_user_meta_data ->> 'account_role' in ('parent', 'teacher')
    then u.raw_user_meta_data ->> 'account_role'
  when exists (
    select 1
    from public.teacher_applications a
    where a.user_id = p.id
  ) or exists (
    select 1
    from public.student_access a
    where a.adult_id = p.id
      and a.access_role = 'teacher'
  ) then 'teacher'
  when exists (
    select 1
    from public.student_access a
    where a.adult_id = p.id
      and a.access_role = 'parent'
  ) then 'parent'
  else null
end
from auth.users u
where u.id = p.id
  and p.account_role is null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_account_role_check'
  ) then
    alter table public.profiles
      add constraint profiles_account_role_check
      check (account_role in ('parent', 'teacher'));
  end if;
end
$$;

insert into public.teacher_applications (
  user_id, status, submitted_at, reviewed_at, reviewed_by, decision_note
)
select p.id, 'approved', now(), now(), null, 'Teacher access migrated from the saved account role.'
from public.profiles p
where p.account_role = 'teacher'
on conflict (user_id) do update
  set status = 'approved',
      reviewed_at = now(),
      reviewed_by = null,
      decision_note = 'Teacher access migrated from the saved account role.';

create or replace function public.bloompath_handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_account_role text;
begin
  v_account_role := case
    when new.raw_user_meta_data ->> 'account_role' = 'teacher' then 'teacher'
    else 'parent'
  end;

  insert into public.profiles (id, full_name, account_role)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'BloomPath account'
    ),
    v_account_role
  )
  on conflict (id) do update
    set account_role = excluded.account_role;

  if v_account_role = 'teacher' then
    insert into public.teacher_applications (
      user_id, status, submitted_at, reviewed_at, reviewed_by, decision_note
    ) values (
      new.id, 'approved', now(), now(), null, 'Teacher access enabled at signup.'
    )
    on conflict (user_id) do update
      set status = 'approved',
          reviewed_at = now(),
          reviewed_by = null,
          decision_note = 'Teacher access enabled at signup.';
  end if;

  return new;
end
$$;

revoke all on function public.bloompath_handle_new_auth_user() from public, anon, authenticated;

drop function if exists public.enable_teacher_access();

notify pgrst, 'reload schema';

commit;
