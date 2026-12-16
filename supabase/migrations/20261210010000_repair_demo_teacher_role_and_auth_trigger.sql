-- Repair the confirmed demo teacher profile and install role-aware Auth provisioning.
-- Does not create Auth users or alter student, parent-link, or progress records.

begin;

do $$
begin
  if to_regclass('public.profiles') is null then
    raise exception 'BloomPath repair stopped: public.profiles is missing.';
  end if;
  if to_regclass('public.teacher_applications') is null then
    raise exception 'BloomPath repair stopped: public.teacher_applications is missing. Apply and verify its prerequisite schema migration first.';
  end if;
end
$$;

alter table public.profiles
  add column if not exists account_role text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_account_role_check'
  ) then
    alter table public.profiles
      add constraint profiles_account_role_check
      check (account_role in ('parent', 'teacher')) not valid;
  end if;
end
$$;

insert into public.profiles (id, full_name, account_role)
select
  u.id,
  coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
    nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
    'BloomPath account'
  ),
  'teacher'
from auth.users u
where (
  u.id = 'ad08ac6c-275e-4f0b-85d5-9904fa126e8e'::uuid
  and lower(u.email) = lower('teacher.demo@bloompath.test')
  and u.email_confirmed_at is not null
)
or (u.raw_user_meta_data ->> 'account_role' = 'teacher')
on conflict (id) do update
  set account_role = 'teacher',
      full_name = coalesce(nullif(trim(public.profiles.full_name), ''), excluded.full_name);

update public.profiles p
set account_role = 'teacher'
from auth.users u
where p.id = 'ad08ac6c-275e-4f0b-85d5-9904fa126e8e'::uuid
  and u.id = p.id
  and lower(u.email) = lower('teacher.demo@bloompath.test')
  and u.email_confirmed_at is not null;

insert into public.teacher_applications (
  user_id, status, submitted_at, reviewed_at, reviewed_by, decision_note
)
select
  p.id,
  'approved',
  now(),
  now(),
  null,
  case
    when p.id = 'ad08ac6c-275e-4f0b-85d5-9904fa126e8e'::uuid
      then 'Existing confirmed BloomPath demo teacher role repaired.'
    else 'Teacher access enabled from saved account role.'
  end
from public.profiles p
where p.account_role = 'teacher'
on conflict (user_id) do update
  set status = 'approved',
      reviewed_at = now(),
      reviewed_by = null,
      decision_note = excluded.decision_note;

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

drop trigger if exists bloompath_on_auth_user_created on auth.users;
create trigger bloompath_on_auth_user_created
after insert on auth.users
for each row execute function public.bloompath_handle_new_auth_user();

notify pgrst, 'reload schema';

commit;
