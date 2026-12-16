begin;

-- Student entry is now supervised by a signed-in teacher on the same device.
-- A selected name/avatar is a convenience choice, not an identity credential.
create or replace function public.start_student_practice(p_student_id uuid)
returns table(practice_token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_raw_token text;
  v_token_hash text;
  v_expiry timestamptz;
begin
  if auth.uid() is null
     or not public.is_approved_teacher(auth.uid())
     or not public.can_manage_student(p_student_id) then
    raise exception 'Only the student''s approved teacher can start classroom practice.';
  end if;
  if not exists (select 1 from public.students s where s.id = p_student_id and s.is_active) then
    raise exception 'The student profile is not active.';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_student_id::text), hashtext('student-single-session'));
  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext('student-practice'));

  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'replaced_by_new_session')
  where (student_id = p_student_id or launched_by = auth.uid())
    and ended_at is null;

  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where (student_id = p_student_id or adult_id = auth.uid())
    and ended_at is null;

  delete from public.student_practice_sessions
  where expires_at < now() - interval '1 day';

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := public.hash_practice_token(v_raw_token);
  v_expiry := now() + interval '4 hours';

  insert into public.student_practice_sessions (
    student_id, launched_by, token_hash, expires_at, launch_source
  ) values (
    p_student_id, auth.uid(), v_token_hash, v_expiry, 'adult'
  );

  return query select v_raw_token, v_expiry;
end
$$;

revoke all on function public.start_student_practice(uuid) from public, anon;
grant execute on function public.start_student_practice(uuid) to authenticated;

-- These public student-code RPCs are obsolete. Revoke access without deleting
-- classroom configuration or stored legacy credentials.
revoke all on function public.lookup_classroom_roster(text) from public, anon, authenticated;
revoke all on function public.login_student_with_secret(text, uuid, text) from public, anon, authenticated;
revoke all on function public.rotate_teacher_classroom_code() from public, anon, authenticated;
revoke all on function public.get_teacher_classroom_status() from public, anon, authenticated;
revoke all on function public.set_student_secret_object(uuid, text) from public, anon, authenticated;

create table public.bloom_buddy_request_windows (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  student_id uuid not null references public.students(id) on delete cascade,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0),
  created_at timestamptz not null default now()
);

create table public.bloom_buddy_daily_usage (
  student_id uuid not null references public.students(id) on delete cascade,
  usage_day date not null,
  request_count integer not null default 0 check (request_count >= 0),
  primary key (student_id, usage_day)
);

alter table public.bloom_buddy_request_windows enable row level security;
alter table public.bloom_buddy_daily_usage enable row level security;
revoke all privileges on table public.bloom_buddy_request_windows from public, anon, authenticated;
revoke all privileges on table public.bloom_buddy_daily_usage from public, anon, authenticated;

create or replace function public.consume_bloom_buddy_quota(
  p_student_id uuid,
  p_practice_token text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_hash text;
  v_count integer;
  v_daily_count integer;
  v_usage_day date := (now() at time zone 'UTC')::date;
begin
  if p_student_id is null or not public.is_valid_practice_session(p_student_id, p_practice_token) then
    return false;
  end if;

  v_hash := public.hash_practice_token(p_practice_token);
  insert into public.bloom_buddy_request_windows as current_window (
    token_hash, student_id, window_started_at, request_count, created_at
  ) values (
    v_hash, p_student_id, now(), 1, now()
  )
  on conflict (token_hash) do update
    set window_started_at = case
          when current_window.window_started_at < now() - interval '1 hour' then now()
          else current_window.window_started_at
        end,
        request_count = case
          when current_window.window_started_at < now() - interval '1 hour' then 1
          else current_window.request_count + 1
        end
    where current_window.student_id = excluded.student_id
  returning request_count into v_count;

  if v_count is null then return false; end if;
  insert into public.bloom_buddy_daily_usage as daily_usage (
    student_id, usage_day, request_count
  ) values (
    p_student_id, v_usage_day, 1
  )
  on conflict (student_id, usage_day) do update
    set request_count = daily_usage.request_count + 1
  returning request_count into v_daily_count;

  delete from public.bloom_buddy_request_windows
  where window_started_at < now() - interval '2 days';
  delete from public.bloom_buddy_daily_usage
  where usage_day < v_usage_day - 2;
  return v_count <= 20 and v_daily_count <= 60;
end
$$;

revoke all on function public.consume_bloom_buddy_quota(uuid, text) from public, authenticated;
grant execute on function public.consume_bloom_buddy_quota(uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
