begin;

alter table public.students
  add column if not exists daily_time_limit_minutes integer;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.students'::regclass
      and conname = 'students_daily_time_limit_minutes_check'
  ) then
    alter table public.students
      add constraint students_daily_time_limit_minutes_check
      check (
        daily_time_limit_minutes is null
        or daily_time_limit_minutes between 5 and 240
      ) not valid;
  end if;
end
$$;

create or replace function public.bloompath_student_daily_used_seconds(p_student_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_day_start timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_used_seconds integer;
begin
  select coalesce(sum(extract(epoch from upper(spans.time_range) - lower(spans.time_range)))::integer, 0)
    into v_used_seconds
  from (
    select unnest(range_agg(tstzrange(
      greatest(ls.started_at, v_day_start),
      least(
        coalesce(ls.ended_at, now()),
        ls.last_seen_at + interval '2 minutes',
        now(),
        v_day_start + interval '1 day'
      ),
      '[)'
    ))) as time_range
    from public.learning_sessions ls
    where ls.student_id = p_student_id
      and ls.started_at < v_day_start + interval '1 day'
      and least(
        coalesce(ls.ended_at, now()),
        ls.last_seen_at + interval '2 minutes',
        now(),
        v_day_start + interval '1 day'
      ) > greatest(ls.started_at, v_day_start)
  ) spans;

  return greatest(coalesce(v_used_seconds, 0), 0);
end
$$;

create or replace function public.bloompath_enforce_daily_time_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_limit_minutes integer;
  v_used_seconds integer;
  v_day_start timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
begin
  perform pg_advisory_xact_lock(
    hashtext(new.student_id::text),
    hashtext('bloompath_daily_time_limit')
  );

  select s.daily_time_limit_minutes
    into v_limit_minutes
  from public.students s
  where s.id = new.student_id
  for update;

  if not found or v_limit_minutes is null then
    return new;
  end if;

  v_used_seconds := public.bloompath_student_daily_used_seconds(new.student_id);

  if tg_table_name = 'progress' and not exists (
    select 1
    from public.learning_sessions ls
    where ls.student_id = new.student_id
      and ls.started_at < now()
      and least(
        coalesce(ls.ended_at, now()),
        ls.last_seen_at + interval '2 minutes',
        now()
      ) > v_day_start
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'A recorded learning session is required while a daily time limit is set.';
  end if;

  if v_used_seconds >= v_limit_minutes * 60 then
    raise exception using
      errcode = 'P0001',
      message = 'The Student daily learning time limit has been reached.';
  end if;

  return new;
end
$$;

drop trigger if exists bloompath_enforce_session_daily_time_limit on public.learning_sessions;
create trigger bloompath_enforce_session_daily_time_limit
before insert or update of last_seen_at on public.learning_sessions
for each row execute function public.bloompath_enforce_daily_time_limit();

drop trigger if exists bloompath_enforce_progress_daily_time_limit on public.progress;
create trigger bloompath_enforce_progress_daily_time_limit
before insert or update on public.progress
for each row execute function public.bloompath_enforce_daily_time_limit();

create or replace function public.set_student_daily_time_limit(
  p_student_id uuid,
  p_limit_minutes integer
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_limit_minutes integer;
begin
  if auth.uid() is null or not public.can_manage_student(p_student_id) then
    raise exception 'You do not have permission to change this Student''s daily learning time limit.';
  end if;

  if p_limit_minutes is not null and p_limit_minutes not between 5 and 240 then
    raise exception 'The daily learning time limit must be between 5 and 240 minutes.';
  end if;

  update public.students s
  set daily_time_limit_minutes = p_limit_minutes
  where s.id = p_student_id
    and s.is_active
  returning s.daily_time_limit_minutes into v_limit_minutes;

  if not found then
    raise exception 'The active Student profile was not found.';
  end if;

  return v_limit_minutes;
end
$$;

create or replace function public.get_student_daily_time_budget(
  p_student_id uuid,
  p_practice_token text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_limit_minutes integer;
  v_used_seconds integer;
begin
  if p_student_id is null or not (
    (auth.uid() is not null and public.can_view_student(p_student_id))
    or public.is_valid_practice_session(p_student_id, p_practice_token)
  ) then
    raise exception 'You do not have permission to view this Student''s daily learning time.';
  end if;

  select s.daily_time_limit_minutes
    into v_limit_minutes
  from public.students s
  where s.id = p_student_id;

  if not found then
    raise exception 'The Student profile was not found.';
  end if;

  v_used_seconds := public.bloompath_student_daily_used_seconds(p_student_id);

  return jsonb_build_object(
    'daily_limit_minutes', v_limit_minutes,
    'used_seconds', v_used_seconds,
    'remaining_seconds',
      case
        when v_limit_minutes is null then null
        else greatest(v_limit_minutes * 60 - v_used_seconds, 0)
      end,
    'resets_at',
      (date_trunc('day', now() at time zone 'UTC') + interval '1 day') at time zone 'UTC'
  );
end
$$;

revoke all on function public.bloompath_student_daily_used_seconds(uuid) from public, anon, authenticated;
revoke all on function public.bloompath_enforce_daily_time_limit() from public, anon, authenticated;
revoke all on function public.set_student_daily_time_limit(uuid, integer) from public, anon;
grant execute on function public.set_student_daily_time_limit(uuid, integer) to authenticated;
revoke all on function public.get_student_daily_time_budget(uuid, text) from public;
grant execute on function public.get_student_daily_time_budget(uuid, text) to anon, authenticated;

commit;
