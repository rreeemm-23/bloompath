-- BloomPath backend schema additions (migration 20260404000000).
-- NOT EXECUTED. Review the existing project and run only after taking a backup.
-- This migration does not drop or rewrite existing student, profile, or progress rows.

begin;

do $$
declare
  missing_columns text;
  orphan_count bigint;
begin
  select string_agg(required.table_name || '.' || required.column_name, ', ')
    into missing_columns
  from (values
    ('profiles', 'id'), ('profiles', 'full_name'), ('profiles', 'created_at'),
    ('students', 'id'), ('students', 'owner_id'), ('students', 'name'), ('students', 'avatar'),
    ('student_access', 'id'), ('student_access', 'adult_id'), ('student_access', 'student_id'),
    ('student_access', 'access_role'),
    ('progress', 'id'), ('progress', 'student_id'), ('progress', 'activity_id'),
    ('progress', 'category'), ('progress', 'score'), ('progress', 'attempts'), ('progress', 'completed_at'),
    ('invite_codes', 'id'), ('invite_codes', 'student_id'), ('invite_codes', 'created_by'),
    ('invite_codes', 'code_hash'), ('invite_codes', 'expires_at'), ('invite_codes', 'redeemed_by'),
    ('invite_codes', 'redeemed_at')
  ) as required(table_name, column_name)
  where not exists (
    select 1
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = required.table_name
      and c.column_name = required.column_name
  );

  if missing_columns is not null then
    raise exception 'BloomPath migration stopped: expected existing columns are missing: %', missing_columns;
  end if;

  select count(*) into orphan_count
  from public.profiles p
  left join auth.users u on u.id = p.id
  where u.id is null;
  if orphan_count > 0 then
    raise exception 'BloomPath migration stopped: % profile rows do not match auth.users.id. Reconcile those accounts before adding the foreign key.', orphan_count;
  end if;
end
$$;

-- Existing Auth users without a profile receive a minimal profile. Existing
-- profiles are left unchanged. This runs only after the orphan preflight above.
insert into public.profiles (id, full_name)
select u.id,
       coalesce(
         nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
         nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
         'BloomPath account'
       )
from auth.users u
on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    where c.contype = 'f'
      and c.conrelid = 'public.profiles'::regclass
      and c.confrelid = 'auth.users'::regclass
      and c.conkey = array[
        (select attnum from pg_attribute
         where attrelid = 'public.profiles'::regclass and attname = 'id')
      ]::smallint[]
      and c.confkey = array[
        (select attnum from pg_attribute
         where attrelid = 'auth.users'::regclass and attname = 'id')
      ]::smallint[]
  ) then
    alter table public.profiles
      add constraint profiles_auth_users_id_fkey
      foreign key (id) references auth.users(id) on delete cascade;
  end if;
end
$$;

alter table public.students
  add column if not exists is_active boolean not null default true;

alter table public.progress
  add column if not exists total integer,
  add column if not exists turns integer;

alter table public.invite_codes
  add column if not exists access_role text not null default 'parent',
  add column if not exists recipient_email text,
  add column if not exists revoked_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.invite_codes'::regclass
      and conname = 'invite_codes_access_role_check'
  ) then
    alter table public.invite_codes
      add constraint invite_codes_access_role_check
      check (access_role in ('parent', 'teacher')) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.progress'::regclass
      and conname = 'progress_score_bounds_check'
  ) then
    alter table public.progress
      add constraint progress_score_bounds_check
      check (
        (score is null or score >= 0)
        and (total is null or total > 0)
        and (score is null or total is null or score <= total)
      ) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.progress'::regclass
      and conname = 'progress_attempts_positive_check'
  ) then
    alter table public.progress
      add constraint progress_attempts_positive_check
      check (attempts > 0) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.progress'::regclass
      and conname = 'progress_turns_positive_check'
  ) then
    alter table public.progress
      add constraint progress_turns_positive_check
      check (turns is null or turns > 0) not valid;
  end if;
end
$$;

create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.teacher_applications (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null,
  decision_note text
);

create table public.ownership_transfer_requests (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id),
  initiated_by uuid not null references public.profiles(id),
  recipient_email text not null,
  code_hash text not null unique,
  expires_at timestamptz not null,
  accepted_by uuid references public.profiles(id),
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.student_ownership_audit (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null,
  old_owner_id uuid,
  new_owner_id uuid not null,
  actor_id uuid,
  event_type text not null check (event_type in ('owner_transfer', 'admin_recovery')),
  reason text,
  created_at timestamptz not null default now()
);

create table public.learning_sessions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id),
  adult_id uuid references public.profiles(id) on delete set null,
  activity_id text,
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ended_at timestamptz,
  duration_seconds integer,
  constraint learning_sessions_time_order_check
    check (ended_at is null or ended_at >= started_at),
  constraint learning_sessions_duration_check
    check (duration_seconds is null or duration_seconds >= 0)
);

create table public.student_practice_sessions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id),
  launched_by uuid not null references public.profiles(id) on delete cascade,
  token_hash text not null unique,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz
);

create index if not exists students_owner_active_idx
  on public.students (owner_id, is_active, created_at);
create index if not exists student_access_adult_student_idx
  on public.student_access (adult_id, student_id);
create index if not exists student_access_student_role_idx
  on public.student_access (student_id, access_role);
create index if not exists progress_student_completed_idx
  on public.progress (student_id, completed_at desc);
create index if not exists progress_student_activity_idx
  on public.progress (student_id, activity_id, completed_at desc);
create index if not exists invite_codes_student_created_idx
  on public.invite_codes (student_id, created_at desc);
create unique index invite_codes_code_hash_unique_idx
  on public.invite_codes (code_hash);
create index if not exists ownership_transfer_student_idx
  on public.ownership_transfer_requests (student_id, created_at desc);
create index if not exists learning_sessions_student_started_idx
  on public.learning_sessions (student_id, started_at desc);
create index if not exists student_practice_sessions_student_idx
  on public.student_practice_sessions (student_id, started_at desc);
create unique index learning_sessions_one_open_per_adult_student_idx
  on public.learning_sessions (adult_id, student_id)
  where ended_at is null and adult_id is not null;

-- Normalize only known adult foreign keys to permit safe account cleanup.
-- Student ownership remains restrictive: owned students must be transferred
-- before the Auth account can be deleted.
do $$
declare
  fk record;
  relation_name text;
  column_name text;
  target_schema text;
  target_table text;
  target_column text;
  constraint_name text;
  source_relation regclass;
  target_relation regclass;
  source_attnum smallint;
  target_attnum smallint;
begin
  for fk in
    select * from (values
      ('public', 'profiles', 'id', 'auth', 'users', 'id', 'CASCADE', 'bloompath_profiles_auth_user_fkey'),
      ('public', 'students', 'owner_id', 'public', 'profiles', 'id', 'RESTRICT', 'bloompath_student_owner_fkey'),
      ('public', 'student_access', 'adult_id', 'public', 'profiles', 'id', 'CASCADE', 'bloompath_student_access_adult_fkey'),
      ('public', 'invite_codes', 'created_by', 'public', 'profiles', 'id', 'CASCADE', 'bloompath_invite_created_by_fkey'),
      ('public', 'invite_codes', 'redeemed_by', 'public', 'profiles', 'id', 'SET NULL', 'bloompath_invite_redeemed_by_fkey'),
      ('public', 'teacher_applications', 'user_id', 'public', 'profiles', 'id', 'CASCADE', 'bloompath_teacher_application_user_fkey'),
      ('public', 'teacher_applications', 'reviewed_by', 'public', 'profiles', 'id', 'SET NULL', 'bloompath_teacher_application_reviewer_fkey'),
      ('public', 'ownership_transfer_requests', 'initiated_by', 'public', 'profiles', 'id', 'CASCADE', 'bloompath_transfer_initiator_fkey'),
      ('public', 'ownership_transfer_requests', 'accepted_by', 'public', 'profiles', 'id', 'SET NULL', 'bloompath_transfer_recipient_fkey')
    ) as f(source_schema, source_table, source_column, referenced_schema, referenced_table, referenced_column, on_delete, name)
  loop
    relation_name := fk.source_schema || '.' || fk.source_table;
    column_name := fk.source_column;
    target_schema := fk.referenced_schema;
    target_table := fk.referenced_table;
    target_column := fk.referenced_column;
    constraint_name := fk.name;
    source_relation := to_regclass(relation_name);
    target_relation := to_regclass(target_schema || '.' || target_table);
    if source_relation is null or target_relation is null then
      raise exception 'BloomPath migration stopped: expected relation %.% was not found.', target_schema, target_table;
    end if;

    select a.attnum into source_attnum
    from pg_attribute a where a.attrelid = source_relation and a.attname = column_name and not a.attisdropped;
    select a.attnum into target_attnum
    from pg_attribute a where a.attrelid = target_relation and a.attname = target_column and not a.attisdropped;
    if source_attnum is null or target_attnum is null then
      raise exception 'BloomPath migration stopped: expected foreign-key column %.% or %.% was not found.',
        relation_name, column_name, target_schema || '.' || target_table, target_column;
    end if;

    for constraint_name in
      select c.conname
      from pg_constraint c
      where c.contype = 'f'
        and c.conrelid = source_relation
        and c.confrelid = target_relation
        and c.conkey = array[source_attnum]::smallint[]
        and c.confkey = array[target_attnum]::smallint[]
    loop
      execute format('alter table %s drop constraint %I', source_relation, constraint_name);
    end loop;

    execute format(
      'alter table %s add constraint %I foreign key (%I) references %s (%I) on delete %s',
      source_relation,
      fk.name,
      fk.source_column,
      target_relation,
      fk.referenced_column,
      fk.on_delete
    );
  end loop;
end
$$;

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
  return new;
end
$$;

revoke all on function public.bloompath_handle_new_auth_user() from public, anon, authenticated;
drop trigger if exists bloompath_on_auth_user_created on auth.users;
create trigger bloompath_on_auth_user_created
after insert on auth.users
for each row execute function public.bloompath_handle_new_auth_user();

commit;
