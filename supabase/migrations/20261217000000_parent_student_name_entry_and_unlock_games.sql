-- Parent account link hardening, name-first student entry roster/launch RPCs,
-- and unlocking all 13 games across easy/medium/hard difficulties.

begin;

-- ---------- 1. Confirm parent usernames & harden parent-student linking ----------

update auth.users
set email_confirmed_at = coalesce(email_confirmed_at, now())
where email like '%@bloompath.test'
  and email_confirmed_at is null;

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
  v_parent_role text;
  v_parent_email text;
  v_parent_meta jsonb;
  v_parent_name text;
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

  select u.email, coalesce(u.raw_user_meta_data, '{}'::jsonb)
    into v_parent_email, v_parent_meta
  from auth.users u
  where u.id = p_parent_id;

  if not found then
    raise exception 'Parent account was not found.';
  end if;

  v_parent_name := coalesce(
    nullif(trim(v_parent_meta ->> 'full_name'), ''),
    nullif(split_part(coalesce(v_parent_email, ''), '@', 1), ''),
    'Parent'
  );

  insert into public.profiles (id, full_name, account_role)
  values (p_parent_id, v_parent_name, 'parent')
  on conflict (id) do update
    set full_name = coalesce(nullif(trim(public.profiles.full_name), ''), excluded.full_name),
        account_role = coalesce(public.profiles.account_role, 'parent')
  returning account_role into v_parent_role;

  if v_parent_role <> 'parent' then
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

-- ---------- 2. Name-first student login (no avatars on name list) ----------

create or replace function public.list_student_entry_roster()
returns table(
  id uuid,
  name text
)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select s.id, s.name
  from public.students s
  where s.is_active
    and public.is_approved_teacher(s.owner_id)
  order by lower(s.name), s.created_at;
$$;

revoke all on function public.list_student_entry_roster() from public;
grant execute on function public.list_student_entry_roster() to anon, authenticated;

create or replace function public.start_student_practice_for_student(
  p_student_id uuid,
  p_avatar text default null
)
returns table(
  practice_token text,
  expires_at timestamptz,
  student_id uuid,
  name text,
  avatar text,
  difficulty text
)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_student public.students;
  v_avatar text := nullif(trim(coalesce(p_avatar, '')), '');
  v_raw_token text;
  v_token_hash text;
  v_expiry timestamptz;
begin
  if p_student_id is null then
    raise exception 'Pick your name to start learning.';
  end if;

  select s.* into v_student
  from public.students s
  where s.id = p_student_id
    and s.is_active
    and public.is_approved_teacher(s.owner_id);

  if not found then
    raise exception 'That learner is not ready yet. Ask your teacher for help.';
  end if;

  if v_avatar is not null and length(v_avatar) <= 80 then
    update public.students
    set avatar = v_avatar
    where id = v_student.id
      and avatar is distinct from v_avatar;
    v_student.avatar := v_avatar;
  end if;

  perform pg_advisory_xact_lock(hashtext(v_student.id::text), hashtext('student-single-session'));

  update public.student_practice_sessions
  set ended_at = coalesce(ended_at, now()),
      revoked_reason = coalesce(revoked_reason, 'replaced_by_new_session')
  where public.student_practice_sessions.student_id = v_student.id
    and ended_at is null;

  update public.learning_sessions
  set ended_at = now(),
      duration_seconds = greatest(
        0,
        floor(extract(epoch from (least(now(), last_seen_at + interval '2 minutes') - started_at)))::integer
      )
  where public.learning_sessions.student_id = v_student.id
    and ended_at is null;

  delete from public.student_practice_sessions
  where expires_at < now() - interval '1 day';

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := public.hash_practice_token(v_raw_token);
  v_expiry := now() + interval '4 hours';

  insert into public.student_practice_sessions (
    student_id, launched_by, token_hash, expires_at, launch_source
  ) values (
    v_student.id, v_student.owner_id, v_token_hash, v_expiry, 'adult'
  );

  return query select v_raw_token, v_expiry, v_student.id, v_student.name, v_student.avatar, v_student.difficulty;
end
$$;

revoke all on function public.start_student_practice_for_student(uuid, text) from public;
grant execute on function public.start_student_practice_for_student(uuid, text) to anon, authenticated;

-- ---------- 3. Unlock all games across all difficulty levels ----------

create or replace function public.submit_activity_attempt(
  p_student_id uuid,
  p_activity_id text,
  p_responses jsonb,
  p_turns integer default null,
  p_practice_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_catalog public.activity_catalog;
  v_difficulty text;
  v_attempts integer;
  v_is_first boolean;
  v_score integer := 0;
  v_total integer := 0;
  v_incorrect integer := 0;
  v_progress public.progress;
  v_key record;
  v_resp jsonb;
  v_is_correct boolean;
  v_expected_labels jsonb;
  v_submitted_labels jsonb;
begin
  if not public.can_manage_student(p_student_id)
     and not public.is_valid_practice_session(p_student_id, p_practice_token) then
    raise exception 'Approved teacher permission or a valid student practice session is required.';
  end if;

  select s.difficulty into v_difficulty
  from public.students s where s.id = p_student_id and s.is_active;
  if not found then raise exception 'The student profile is not active.'; end if;

  select * into v_catalog
  from public.activity_catalog c
  where c.activity_id = p_activity_id and c.is_active;
  if not found then raise exception 'Unknown learning activity.'; end if;

  if p_responses is null or jsonb_typeof(p_responses) <> 'array' then
    raise exception 'Activity responses must be submitted as an array.';
  end if;
  if p_turns is not null and p_turns <= 0 then
    raise exception 'Turns must be a positive integer.';
  end if;

  if v_catalog.activity_type = 'choice' then
    for v_key in
      select * from public.activity_answer_keys k
      where k.activity_id = p_activity_id and k.difficulty = v_difficulty
      order by k.question_index
    loop
      v_total := v_total + 1;
      v_resp := p_responses -> v_key.question_index;
      v_is_correct := (
        v_resp is not null
        and (v_resp ? 'selectedIndex')
        and (v_resp ->> 'selectedIndex') ~ '^\d+$'
        and ((v_resp ->> 'selectedIndex')::integer = (v_key.answer_payload ->> 'answerIndex')::integer)
        and coalesce((v_resp ->> 'firstTry')::boolean, true)
      );
      if v_is_correct then
        v_score := v_score + 1;
      else
        v_incorrect := v_incorrect + 1;
      end if;
    end loop;
  elsif v_catalog.activity_type = 'order' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_expected_labels := v_key.answer_payload -> 'orderedLabels';
    v_total := jsonb_array_length(v_expected_labels);
    for i in 0..(v_total - 1) loop
      v_resp := p_responses -> i;
      v_is_correct := (
        v_resp is not null
        and (v_resp ->> 'label') = (v_expected_labels ->> i)
        and coalesce((v_resp ->> 'firstTry')::boolean, true)
      );
      if v_is_correct then v_score := v_score + 1; else v_incorrect := v_incorrect + 1; end if;
    end loop;
  elsif v_catalog.activity_type = 'pairs' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_total := (v_key.answer_payload ->> 'pairCount')::integer;
    v_score := least(v_total, greatest(0, jsonb_array_length(p_responses)));
    v_incorrect := greatest(0, coalesce(p_turns, v_total) - v_total);
  elsif v_catalog.activity_type = 'sequence' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_expected_labels := v_key.answer_payload -> 'sequence';
    v_total := jsonb_array_length(v_expected_labels);
    v_submitted_labels := p_responses -> 0 -> 'sequence';
    if v_submitted_labels is not null and jsonb_typeof(v_submitted_labels) = 'array' then
      for i in 0..(v_total - 1) loop
        if (v_submitted_labels ->> i) = (v_expected_labels ->> i) then
          v_score := v_score + 1;
        else
          v_incorrect := v_incorrect + 1;
        end if;
      end loop;
    else
      v_incorrect := v_total;
    end if;
  elsif v_catalog.activity_type = 'typing' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id and k.difficulty = v_difficulty and k.question_index = 0;
    v_total := greatest(1, jsonb_array_length(p_responses));
    for i in 0..(jsonb_array_length(p_responses) - 1) loop
      v_resp := p_responses -> i;
      if upper(trim(coalesce(v_resp ->> 'typed', ''))) = upper(trim(coalesce(v_resp ->> 'target', '')))
         and coalesce((v_resp ->> 'firstTry')::boolean, true)
         and (
           (v_key.answer_payload -> 'letters') @> to_jsonb(upper(trim(coalesce(v_resp ->> 'target', ''))))
           or (v_key.answer_payload -> 'words') @> to_jsonb(upper(trim(coalesce(v_resp ->> 'target', ''))))
         ) then
        v_score := v_score + 1;
      else
        v_incorrect := v_incorrect + 1;
      end if;
    end loop;
  end if;

  if v_total <= 0 then
    raise exception 'Activity answer key is missing.';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_student_id::text), hashtext(p_activity_id));
  select coalesce(max(p.attempts), 0) + 1 into v_attempts
  from public.progress p
  where p.student_id = p_student_id and p.activity_id = p_activity_id;

  v_is_first := (v_attempts = 1);

  insert into public.progress (
    student_id, activity_id, category, score, total, turns, attempts,
    difficulty, correct_answers, incorrect_answers, is_first_completion, completed_at
  )
  values (
    p_student_id, p_activity_id, v_catalog.category, v_score, v_total, p_turns, v_attempts,
    v_difficulty, v_score, v_incorrect, v_is_first, now()
  )
  returning * into v_progress;

  for i in 0..(jsonb_array_length(p_responses) - 1) loop
    v_resp := p_responses -> i;
    insert into public.activity_question_attempts (
      progress_id, student_id, activity_id, question_index, submitted_answer, is_correct, attempt_number
    ) values (
      v_progress.id,
      p_student_id,
      p_activity_id,
      i,
      coalesce(v_resp, '{}'::jsonb),
      coalesce((v_resp ->> 'firstTry')::boolean, false),
      v_attempts
    );
  end loop;

  return jsonb_build_object(
    'progress_id', v_progress.id,
    'activity_id', v_progress.activity_id,
    'category', v_progress.category,
    'score', v_progress.score,
    'total', v_progress.total,
    'attempts', v_progress.attempts,
    'difficulty', v_progress.difficulty,
    'is_first_completion', v_progress.is_first_completion,
    'completed_at', v_progress.completed_at
  );
end
$$;

revoke all on function public.submit_activity_attempt(uuid, text, jsonb, integer, text) from public;
grant execute on function public.submit_activity_attempt(uuid, text, jsonb, integer, text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
