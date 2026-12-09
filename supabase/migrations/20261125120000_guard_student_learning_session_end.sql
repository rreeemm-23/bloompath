begin;

create or replace function public.end_student_learning_session(
  p_session_id uuid,
  p_practice_token_hash text
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_duration integer;
  v_student_id uuid;
  v_launched_by uuid;
begin
  if p_practice_token_hash is null or p_practice_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Active student practice session was not found.';
  end if;

  select ps.student_id, ps.launched_by
  into v_student_id, v_launched_by
  from public.student_practice_sessions ps
  join public.students s on s.id = ps.student_id
  where ps.token_hash = p_practice_token_hash
    and ps.ended_at is null
    and ps.expires_at > now()
    and s.is_active
  for update of ps;
  if not found then raise exception 'Active student practice session was not found.'; end if;

  update public.learning_sessions ls
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), ls.last_seen_at + interval '2 minutes') - ls.started_at)))::integer
      )
  where ls.id = p_session_id
    and ls.student_id = v_student_id
    and ls.adult_id = v_launched_by
    and ls.ended_at is null
  returning ls.duration_seconds into v_duration;
  if found then return v_duration; end if;

  select ls.duration_seconds into v_duration
  from public.learning_sessions ls
  where ls.id = p_session_id
    and ls.student_id = v_student_id
    and ls.adult_id = v_launched_by
    and ls.ended_at is not null;
  if not found then raise exception 'Student learning session was not found.'; end if;
  return v_duration;
end
$$;

revoke all on function public.end_student_learning_session(uuid, text) from public, anon, authenticated;
grant execute on function public.end_student_learning_session(uuid, text) to anon, authenticated;

commit;
