-- Parent dashboard/session support, standalone student code entry,
-- editable teacher reviews, and two-way Parent-Teacher Bloom Buddy messaging.

begin;

-- ---------- 1. Profile & role self-healing for Parents and Teachers ----------

insert into public.profiles (id, full_name, account_role)
select
  u.id,
  coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
    nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
    'BloomPath account'
  ),
  case
    when u.raw_user_meta_data ->> 'account_role' = 'teacher' then 'teacher'
    when exists (select 1 from public.teacher_applications ta where ta.user_id = u.id) then 'teacher'
    else 'parent'
  end
from auth.users u
on conflict (id) do update
  set account_role = coalesce(
    public.profiles.account_role,
    excluded.account_role
  );

create or replace function public.ensure_my_profile(p_preferred_role text default null)
returns public.profiles
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_meta jsonb;
  v_existing public.profiles;
  v_role text;
  v_full_name text;
begin
  if v_user_id is null then
    raise exception 'Sign in is required.';
  end if;

  select u.email, coalesce(u.raw_user_meta_data, '{}'::jsonb)
    into v_email, v_meta
  from auth.users u
  where u.id = v_user_id;

  if not found then
    raise exception 'Auth account was not found.';
  end if;

  select * into v_existing
  from public.profiles p
  where p.id = v_user_id;

  v_role := case
    when v_existing.account_role in ('parent', 'teacher') then v_existing.account_role
    when v_meta ->> 'account_role' = 'teacher' then 'teacher'
    when exists (
      select 1 from public.teacher_applications ta
      where ta.user_id = v_user_id and ta.status = 'approved'
    ) then 'teacher'
    when p_preferred_role = 'teacher' and not exists (
      select 1 from public.student_access sa
      where sa.adult_id = v_user_id and sa.access_role = 'parent'
    ) then 'teacher'
    else 'parent'
  end;

  v_full_name := coalesce(
    nullif(trim(v_existing.full_name), ''),
    nullif(trim(v_meta ->> 'full_name'), ''),
    nullif(split_part(coalesce(v_email, ''), '@', 1), ''),
    'BloomPath account'
  );

  insert into public.profiles (id, full_name, account_role)
  values (v_user_id, v_full_name, v_role)
  on conflict (id) do update
    set full_name = coalesce(nullif(trim(public.profiles.full_name), ''), excluded.full_name),
        account_role = coalesce(public.profiles.account_role, excluded.account_role)
  returning * into v_existing;

  if v_existing.account_role = 'teacher' then
    insert into public.teacher_applications (
      user_id, status, submitted_at, reviewed_at, reviewed_by, decision_note
    ) values (
      v_user_id, 'approved', now(), now(), null, 'Teacher access verified on sign-in.'
    )
    on conflict (user_id) do update
      set status = 'approved',
          reviewed_at = coalesce(public.teacher_applications.reviewed_at, now())
      where public.teacher_applications.status <> 'rejected';
  end if;

  return v_existing;
end
$$;

revoke all on function public.ensure_my_profile(text) from public, anon;
grant execute on function public.ensure_my_profile(text) to authenticated;

-- ---------- 2. Parent + Teacher practice launch & standalone Student entry ----------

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
  v_is_teacher boolean;
  v_is_linked_parent boolean;
begin
  if auth.uid() is null then
    raise exception 'Sign in is required to launch a practice session.';
  end if;

  v_is_teacher := public.is_approved_teacher(auth.uid()) and public.can_manage_student(p_student_id);
  v_is_linked_parent := exists (
    select 1
    from public.student_access a
    where a.student_id = p_student_id
      and a.adult_id = auth.uid()
      and a.access_role = 'parent'
  ) and not exists (
    select 1
    from public.teacher_applications ta
    where ta.user_id = auth.uid()
      and ta.status in ('pending', 'rejected')
  );

  if not v_is_teacher and not v_is_linked_parent then
    raise exception 'Only the student''s linked parent or approved teacher can start practice.';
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

create or replace function public.start_student_practice_with_code(
  p_classroom_code text,
  p_student_id uuid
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
  v_code text;
  v_code_hash text;
  v_classroom public.teacher_classrooms;
  v_student public.students;
  v_raw_token text;
  v_token_hash text;
  v_expiry timestamptz;
begin
  v_code := upper(regexp_replace(coalesce(p_classroom_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if length(v_code) <> 10 or p_student_id is null then
    raise exception 'That class entry code did not match. Please try again.';
  end if;

  v_code_hash := encode(pg_catalog.sha256(convert_to('bloompath-classroom:' || v_code, 'UTF8')), 'hex');

  select tc.* into v_classroom
  from public.teacher_classrooms tc
  where tc.code_hash = v_code_hash
    and tc.is_active
    and public.is_approved_teacher(tc.teacher_id);

  if not found then
    raise exception 'That class entry code did not match. Please try again.';
  end if;

  select s.* into v_student
  from public.students s
  where s.id = p_student_id
    and s.is_active
    and s.owner_id = v_classroom.teacher_id;

  if not found then
    raise exception 'That learner was not found in this classroom.';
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
    student_id, launched_by, token_hash, expires_at, launch_source, classroom_code_version
  ) values (
    v_student.id, v_classroom.teacher_id, v_token_hash, v_expiry, 'classroom_code', v_classroom.classroom_code_version
  );

  return query select v_raw_token, v_expiry, v_student.id, v_student.name, v_student.avatar, v_student.difficulty;
end
$$;

create or replace function public.start_student_practice_by_avatar(p_avatar text)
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
  v_avatar text := nullif(trim(coalesce(p_avatar, '')), '');
  v_student public.students;
  v_raw_token text;
  v_token_hash text;
  v_expiry timestamptz;
begin
  if v_avatar is null or length(v_avatar) > 80 then
    raise exception 'Choose a character to start learning.';
  end if;

  select s.* into v_student
  from public.students s
  where s.is_active
    and public.is_approved_teacher(s.owner_id)
  order by
    case when s.avatar = v_avatar then 0 else 1 end,
    s.created_at desc
  limit 1;

  if not found then
    raise exception 'No active student profile is ready yet. Ask your teacher to add a learner.';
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

revoke all on function public.start_student_practice_by_avatar(text) from public;
grant execute on function public.start_student_practice_by_avatar(text) to anon, authenticated;

-- ---------- 3. Editable teacher reviews (checked RPC, no direct deletes) ----------

create or replace function public.bloompath_prevent_review_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Teacher reviews are permanent and cannot be deleted.';
  end if;

  if tg_op = 'UPDATE' and current_setting('bloompath.allow_review_edit', true) = 'on' then
    return new;
  end if;

  -- Permit PostgreSQL ON DELETE SET NULL cascade when an author's profile is deleted.
  if tg_op = 'UPDATE'
     and old.teacher_id is not null
     and new.teacher_id is null
     and not exists (select 1 from public.profiles p where p.id = old.teacher_id)
     and new.id = old.id
     and new.student_id = old.student_id
     and new.review_type = old.review_type
     and new.content = old.content
     and new.teacher_name_snapshot is not distinct from old.teacher_name_snapshot
     and new.created_at = old.created_at
     and new.updated_at = old.updated_at then
    return new;
  end if;

  raise exception 'Teacher reviews can only be edited through the teacher review workflow.';
end
$$;

create or replace function public.update_structured_student_review(
  p_review_id uuid,
  p_review_type text,
  p_content text,
  p_ratings jsonb default '{}'::jsonb,
  p_sections jsonb default '{}'::jsonb
)
returns public.student_reviews
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_existing public.student_reviews;
  v_updated public.student_reviews;
  v_attention integer;
  v_memory integer;
  v_communication integer;
  v_independence integer;
  v_task_completion integer;
  v_strengths text;
  v_improvements text;
  v_difficulties text;
  v_observations text;
  v_suggestions text;
  v_summary text;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teacher permission is required.';
  end if;

  select * into v_existing
  from public.student_reviews r
  where r.id = p_review_id
  for update;

  if not found then
    raise exception 'Teacher review was not found.';
  end if;

  if not public.can_manage_student(v_existing.student_id) then
    raise exception 'Approved teacher permission for this student is required.';
  end if;

  if p_review_type is null or p_review_type not in ('review', 'observation', 'feedback') then
    raise exception 'Choose a valid review type.';
  end if;

  v_attention := nullif(trim(coalesce(p_ratings ->> 'attention', '')), '')::integer;
  v_memory := nullif(trim(coalesce(p_ratings ->> 'memory', '')), '')::integer;
  v_communication := nullif(trim(coalesce(p_ratings ->> 'communication', '')), '')::integer;
  v_independence := nullif(trim(coalesce(p_ratings ->> 'independence', '')), '')::integer;
  v_task_completion := nullif(trim(coalesce(p_ratings ->> 'task_completion', '')), '')::integer;

  if (v_attention is not null and v_attention not between 1 and 5)
     or (v_memory is not null and v_memory not between 1 and 5)
     or (v_communication is not null and v_communication not between 1 and 5)
     or (v_independence is not null and v_independence not between 1 and 5)
     or (v_task_completion is not null and v_task_completion not between 1 and 5) then
    raise exception 'Review ratings must be between 1 and 5.';
  end if;

  v_strengths := nullif(left(trim(coalesce(p_sections ->> 'strengths', '')), 1500), '');
  v_improvements := nullif(left(trim(coalesce(p_sections ->> 'areas_for_improvement', '')), 1500), '');
  v_difficulties := nullif(left(trim(coalesce(p_sections ->> 'observed_difficulties', '')), 1500), '');
  v_observations := nullif(left(trim(coalesce(p_sections ->> 'classroom_observations', '')), 1500), '');
  v_suggestions := nullif(left(trim(coalesce(p_sections ->> 'parent_suggestions', '')), 1500), '');

  v_summary := coalesce(nullif(trim(coalesce(p_content, '')), ''), v_observations, v_strengths, 'Structured teacher review');
  if length(v_summary) not between 1 and 4000 then
    raise exception 'Review summary must be between 1 and 4000 characters.';
  end if;

  perform set_config('bloompath.allow_review_edit', 'on', true);

  update public.student_reviews
  set review_type = p_review_type,
      content = v_summary,
      rating_attention = v_attention,
      rating_memory = v_memory,
      rating_communication = v_communication,
      rating_independence = v_independence,
      rating_task_completion = v_task_completion,
      strengths = v_strengths,
      areas_for_improvement = v_improvements,
      observed_difficulties = v_difficulties,
      classroom_observations = v_observations,
      parent_suggestions = v_suggestions,
      updated_at = now()
  where id = p_review_id
  returning * into v_updated;

  return v_updated;
end
$$;

revoke all on function public.update_structured_student_review(uuid, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.update_structured_student_review(uuid, text, text, jsonb, jsonb) to authenticated;

-- ---------- 4. Two-way Parent-Teacher Messaging RLS & Realtime ----------

drop policy if exists bloompath_student_messages_select_accessible on public.student_messages;
create policy bloompath_student_messages_select_accessible
  on public.student_messages
  for select
  to authenticated
  using (public.can_view_student(student_id));

drop policy if exists bloompath_student_messages_insert_linked on public.student_messages;
create policy bloompath_student_messages_insert_linked
  on public.student_messages
  for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and exists (
      select 1 from public.students s
      where s.id = student_messages.student_id
        and s.is_active
    )
    and (
      (
        sender_role = 'teacher'
        and public.is_approved_teacher(auth.uid())
        and (
          public.can_manage_student(student_messages.student_id)
          or exists (
            select 1 from public.student_access a
            where a.student_id = student_messages.student_id
              and a.adult_id = auth.uid()
              and a.access_role = 'teacher'
          )
        )
      )
      or (
        sender_role = 'parent'
        and exists (
          select 1 from public.student_access a
          where a.student_id = student_messages.student_id
            and a.adult_id = auth.uid()
            and a.access_role = 'parent'
        )
      )
    )
  );

grant select, insert on public.student_messages to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.student_messages;
    exception when duplicate_object or undefined_object then
      null;
    end;
    begin
      alter publication supabase_realtime add table public.app_notifications;
    exception when duplicate_object or undefined_object then
      null;
    end;
  end if;
end
$$;

notify pgrst, 'reload schema';

commit;
