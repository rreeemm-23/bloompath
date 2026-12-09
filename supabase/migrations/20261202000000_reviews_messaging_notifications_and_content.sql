-- Phase 2 & 3: Structured immutable reviews, parent-teacher messaging,
-- automatic in-app notifications, classroom status helper, and
-- difficulty-scaled visual activity content across all 13 activities.
-- Forward-only migration. Do not execute against live production without review.

begin;

-- ---------- 1. Structured Teacher Reviews (extending immutable student_reviews) ----------

alter table public.student_reviews
  add column if not exists rating_attention integer check (rating_attention between 1 and 5),
  add column if not exists rating_memory integer check (rating_memory between 1 and 5),
  add column if not exists rating_communication integer check (rating_communication between 1 and 5),
  add column if not exists rating_independence integer check (rating_independence between 1 and 5),
  add column if not exists rating_task_completion integer check (rating_task_completion between 1 and 5),
  add column if not exists strengths text,
  add column if not exists areas_for_improvement text,
  add column if not exists observed_difficulties text,
  add column if not exists classroom_observations text,
  add column if not exists parent_suggestions text;

create or replace function public.create_structured_student_review(
  p_student_id uuid,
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
  v_review public.student_reviews;
  v_teacher_name text;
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
  if auth.uid() is null or not public.is_approved_teacher(auth.uid())
     or not public.can_manage_student(p_student_id) then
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

  select coalesce(nullif(trim(p.full_name), ''), 'Teacher') into v_teacher_name
  from public.profiles p where p.id = auth.uid();

  insert into public.student_reviews (
    student_id, teacher_id, teacher_name_snapshot, review_type, content,
    rating_attention, rating_memory, rating_communication, rating_independence, rating_task_completion,
    strengths, areas_for_improvement, observed_difficulties, classroom_observations, parent_suggestions
  ) values (
    p_student_id, auth.uid(), coalesce(v_teacher_name, 'Teacher'), p_review_type, v_summary,
    v_attention, v_memory, v_communication, v_independence, v_task_completion,
    v_strengths, v_improvements, v_difficulties, v_observations, v_suggestions
  )
  returning * into v_review;

  return v_review;
end
$$;

revoke all on function public.create_structured_student_review(uuid, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.create_structured_student_review(uuid, text, text, jsonb, jsonb) to authenticated;

-- ---------- 2. Student-Scoped Parent-Teacher Messaging ----------

create table public.student_messages (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  sender_id uuid references public.profiles(id) on delete set null,
  sender_role text not null check (sender_role in ('teacher', 'parent')),
  sender_name_snapshot text not null,
  review_id uuid references public.student_reviews(id) on delete set null,
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index student_messages_student_created_idx
  on public.student_messages (student_id, created_at asc);

alter table public.student_messages enable row level security;

create policy bloompath_student_messages_select_accessible
  on public.student_messages
  for select
  to authenticated
  using (public.can_view_student(student_id));

revoke all privileges on table public.student_messages from public, anon, authenticated;
grant select on public.student_messages to authenticated;

create or replace function public.bloompath_prevent_message_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception 'Student messages are permanent communication records and cannot be edited or deleted.';
end
$$;

drop trigger if exists bloompath_student_messages_immutable on public.student_messages;
create trigger bloompath_student_messages_immutable
before update or delete on public.student_messages
for each row execute function public.bloompath_prevent_message_mutation();

create or replace function public.send_student_message(
  p_student_id uuid,
  p_body text,
  p_review_id uuid default null
)
returns public.student_messages
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_msg public.student_messages;
  v_sender_name text;
  v_sender_role text;
  v_is_active boolean;
begin
  if auth.uid() is null then
    raise exception 'Sign in to send a message.';
  end if;

  if not public.can_view_student(p_student_id) then
    raise exception 'You do not have permission to message about this student.';
  end if;

  select s.is_active into v_is_active
  from public.students s where s.id = p_student_id;
  if not coalesce(v_is_active, false) then
    raise exception 'Archived students cannot receive new messages.';
  end if;

  if p_body is null or length(trim(p_body)) not between 1 and 2000 then
    raise exception 'Message must be between 1 and 2000 characters.';
  end if;

  if p_review_id is not null and not exists (
    select 1 from public.student_reviews r
    where r.id = p_review_id and r.student_id = p_student_id
  ) then
    raise exception 'Referenced teacher review was not found for this student.';
  end if;

  if public.is_approved_teacher(auth.uid()) and (
    public.can_manage_student(p_student_id)
    or exists (
      select 1 from public.student_access a
      where a.student_id = p_student_id and a.adult_id = auth.uid() and a.access_role = 'teacher'
    )
  ) then
    v_sender_role := 'teacher';
  elsif exists (
    select 1 from public.student_access a
    where a.student_id = p_student_id and a.adult_id = auth.uid() and a.access_role = 'parent'
  ) then
    v_sender_role := 'parent';
  else
    raise exception 'Only linked parents or approved teachers can send student messages.';
  end if;

  select coalesce(nullif(trim(p.full_name), ''), initcap(v_sender_role)) into v_sender_name
  from public.profiles p where p.id = auth.uid();

  insert into public.student_messages (
    student_id, sender_id, sender_role, sender_name_snapshot, review_id, body
  ) values (
    p_student_id, auth.uid(), v_sender_role, coalesce(v_sender_name, initcap(v_sender_role)), p_review_id, trim(p_body)
  )
  returning * into v_msg;

  return v_msg;
end
$$;

revoke all on function public.send_student_message(uuid, text, uuid) from public, anon;
grant execute on function public.send_student_message(uuid, text, uuid) to authenticated;

-- ---------- 3. Automatic In-App Notifications (Reviews & Messages) ----------

create table public.app_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete restrict,
  event_type text not null check (event_type in ('review', 'message')),
  ref_id uuid not null,
  actor_name text not null,
  summary text not null,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index app_notifications_recipient_idx
  on public.app_notifications (recipient_id, is_read, created_at desc);

alter table public.app_notifications enable row level security;

create policy bloompath_app_notifications_select_own
  on public.app_notifications
  for select
  to authenticated
  using (recipient_id = auth.uid() and public.can_view_student(student_id));

revoke all privileges on table public.app_notifications from public, anon, authenticated;
grant select on public.app_notifications to authenticated;

create or replace function public.bloompath_notify_on_review()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_student_name text;
begin
  select s.name into v_student_name from public.students s where s.id = new.student_id;

  insert into public.app_notifications (
    recipient_id, student_id, event_type, ref_id, actor_name, summary
  )
  select distinct a.adult_id,
    new.student_id,
    'review',
    new.id,
    coalesce(nullif(new.teacher_name_snapshot, ''), 'Teacher'),
    coalesce(nullif(new.teacher_name_snapshot, ''), 'Teacher')
      || ' added a new review for ' || coalesce(v_student_name, 'your child') || '.'
  from public.student_access a
  where a.student_id = new.student_id
    and a.access_role = 'parent'
    and a.adult_id is distinct from new.teacher_id
    and not exists (
      select 1 from public.teacher_applications ta
      where ta.user_id = a.adult_id and ta.status in ('pending', 'rejected')
    );

  return new;
end
$$;

drop trigger if exists bloompath_student_reviews_notify on public.student_reviews;
create trigger bloompath_student_reviews_notify
after insert on public.student_reviews
for each row execute function public.bloompath_notify_on_review();

create or replace function public.bloompath_notify_on_message()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_student_name text;
  v_owner_id uuid;
begin
  select s.name, s.owner_id into v_student_name, v_owner_id
  from public.students s where s.id = new.student_id;

  insert into public.app_notifications (
    recipient_id, student_id, event_type, ref_id, actor_name, summary
  )
  select distinct r.recipient_id,
    new.student_id,
    'message',
    new.id,
    coalesce(nullif(new.sender_name_snapshot, ''), initcap(new.sender_role)),
    coalesce(nullif(new.sender_name_snapshot, ''), initcap(new.sender_role))
      || ' sent a message about ' || coalesce(v_student_name, 'Student') || '.'
  from (
    select v_owner_id as recipient_id
    where v_owner_id is not null and public.is_approved_teacher(v_owner_id)
    union
    select a.adult_id as recipient_id
    from public.student_access a
    where a.student_id = new.student_id
      and (
        a.access_role = 'parent'
        or (a.access_role = 'teacher' and public.is_approved_teacher(a.adult_id))
      )
  ) r
  where r.recipient_id is not null
    and r.recipient_id is distinct from new.sender_id
    and not exists (
      select 1 from public.teacher_applications ta
      where ta.user_id = r.recipient_id and ta.status in ('pending', 'rejected')
    );

  return new;
end
$$;

drop trigger if exists bloompath_student_messages_notify on public.student_messages;
create trigger bloompath_student_messages_notify
after insert on public.student_messages
for each row execute function public.bloompath_notify_on_message();

create or replace function public.mark_student_notifications_read(p_student_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in to update notifications.';
  end if;

  update public.app_notifications n
  set is_read = true,
      read_at = coalesce(read_at, now())
  where n.recipient_id = auth.uid()
    and not n.is_read
    and (p_student_id is null or n.student_id = p_student_id);

  get diagnostics v_count = row_count;
  return coalesce(v_count, 0);
end
$$;

revoke all on function public.mark_student_notifications_read(uuid) from public, anon;
grant execute on function public.mark_student_notifications_read(uuid) to authenticated;

-- ---------- 4. Teacher Classroom Code Status Helper (without exposing hash) ----------

create or replace function public.get_teacher_classroom_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_row public.teacher_classrooms;
begin
  if auth.uid() is null or not public.is_approved_teacher(auth.uid()) then
    raise exception 'Approved teacher permission is required.';
  end if;

  select * into v_row
  from public.teacher_classrooms c
  where c.teacher_id = auth.uid();

  if not found then
    return jsonb_build_object(
      'has_code', false,
      'classroom_code_version', 0,
      'is_active', false,
      'rotated_at', null
    );
  end if;

  return jsonb_build_object(
    'has_code', true,
    'classroom_code_version', v_row.classroom_code_version,
    'is_active', v_row.is_active,
    'rotated_at', v_row.rotated_at
  );
end
$$;

revoke all on function public.get_teacher_classroom_status() from public, anon;
grant execute on function public.get_teacher_classroom_status() to authenticated;

-- ---------- 5. Enrich Server Activity Content Across Easy / Medium / Hard ----------

alter table public.activity_answer_keys
  add column if not exists metadata_json jsonb not null default '{}'::jsonb;

delete from public.activity_answer_keys;

-- 1. find-the-letter (choice)
insert into public.activity_answer_keys (activity_id, difficulty, question_index, prompt, options_json, metadata_json, answer_payload) values
-- Easy
('find-the-letter', 'easy', 0, 'Which one is the letter A?',
  '[{"label":"A","visual":{"type":"text","text":"A"}},{"label":"O","visual":{"type":"text","text":"O"}}]'::jsonb,
  '{"speak":"Which one is the letter A?","visual":{"type":"text","text":"A"},"visualLabel":"The letter A","largeLabels":true,"hint":"Look for the letter with a pointed top like a tent."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('find-the-letter', 'easy', 1, 'Which one is the letter B?',
  '[{"label":"M","visual":{"type":"text","text":"M"}},{"label":"B","visual":{"type":"text","text":"B"}}]'::jsonb,
  '{"speak":"Which one is the letter B?","visual":{"type":"text","text":"B"},"visualLabel":"The letter B","largeLabels":true,"hint":"B has two round bumps."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('find-the-letter', 'easy', 2, 'Which one is the letter C?',
  '[{"label":"C","visual":{"type":"text","text":"C"}},{"label":"L","visual":{"type":"text","text":"L"}}]'::jsonb,
  '{"speak":"Which one is the letter C?","visual":{"type":"text","text":"C"},"visualLabel":"The letter C","largeLabels":true,"hint":"C curves like a half moon."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
-- Medium
('find-the-letter', 'medium', 0, 'Which one is the letter A?',
  '[{"label":"A","visual":{"type":"text","text":"A"}},{"label":"O","visual":{"type":"text","text":"O"}},{"label":"T","visual":{"type":"text","text":"T"}}]'::jsonb,
  '{"speak":"Which one is the letter A?","visual":{"type":"text","text":"A"},"visualLabel":"The letter A","largeLabels":true,"hint":"A is for Apple."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('find-the-letter', 'medium', 1, 'Which one is the letter B?',
  '[{"label":"M","visual":{"type":"text","text":"M"}},{"label":"B","visual":{"type":"text","text":"B"}},{"label":"S","visual":{"type":"text","text":"S"}}]'::jsonb,
  '{"speak":"Which one is the letter B?","visual":{"type":"text","text":"B"},"visualLabel":"The letter B","largeLabels":true,"hint":"B is for Ball."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('find-the-letter', 'medium', 2, 'Which one is the letter C?',
  '[{"label":"L","visual":{"type":"text","text":"L"}},{"label":"K","visual":{"type":"text","text":"K"}},{"label":"C","visual":{"type":"text","text":"C"}}]'::jsonb,
  '{"speak":"Which one is the letter C?","visual":{"type":"text","text":"C"},"visualLabel":"The letter C","largeLabels":true,"hint":"C is for Cat."}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('find-the-letter', 'medium', 3, 'Which one is the letter D?',
  '[{"label":"B","visual":{"type":"text","text":"B"}},{"label":"D","visual":{"type":"text","text":"D"}},{"label":"P","visual":{"type":"text","text":"P"}}]'::jsonb,
  '{"speak":"Which one is the letter D?","visual":{"type":"text","text":"D"},"visualLabel":"The letter D","largeLabels":true,"hint":"D has one straight line and one big round belly."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
-- Hard
('find-the-letter', 'hard', 0, 'Which letter starts the word SUN?',
  '[{"label":"S","visual":{"type":"text","text":"S"}},{"label":"Z","visual":{"type":"text","text":"Z"}},{"label":"C","visual":{"type":"text","text":"C"}},{"label":"M","visual":{"type":"text","text":"M"}}]'::jsonb,
  '{"speak":"Which letter starts the word sun?","visual":{"type":"icon","name":"sun"},"visualLabel":"A bright sun","largeLabels":true,"hint":"Say Sss-un gently."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('find-the-letter', 'hard', 1, 'Which letter starts the word BOOK?',
  '[{"label":"D","visual":{"type":"text","text":"D"}},{"label":"B","visual":{"type":"text","text":"B"}},{"label":"P","visual":{"type":"text","text":"P"}},{"label":"R","visual":{"type":"text","text":"R"}}]'::jsonb,
  '{"speak":"Which letter starts the word book?","visual":{"type":"icon","name":"book"},"visualLabel":"A book","largeLabels":true,"hint":"Buh-book starts with B."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('find-the-letter', 'hard', 2, 'Which letter starts the word FISH?',
  '[{"label":"E","visual":{"type":"text","text":"E"}},{"label":"T","visual":{"type":"text","text":"T"}},{"label":"F","visual":{"type":"text","text":"F"}},{"label":"P","visual":{"type":"text","text":"P"}}]'::jsonb,
  '{"speak":"Which letter starts the word fish?","visual":{"type":"icon","name":"fish"},"visualLabel":"A swimming fish","largeLabels":true,"hint":"Fff-fish starts with F."}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('find-the-letter', 'hard', 3, 'Which letter starts the word APPLE?',
  '[{"label":"A","visual":{"type":"text","text":"A"}},{"label":"V","visual":{"type":"text","text":"V"}},{"label":"H","visual":{"type":"text","text":"H"}},{"label":"N","visual":{"type":"text","text":"N"}}]'::jsonb,
  '{"speak":"Which letter starts the word apple?","visual":{"type":"icon","name":"apple"},"visualLabel":"A crisp apple","largeLabels":true,"hint":"A-apple starts with A."}'::jsonb,
  '{"answerIndex":0}'::jsonb),

-- 2. count-the-objects (choice)
('count-the-objects', 'easy', 0, 'How many red stars can you see?',
  '[{"label":"1"},{"label":"2"}]'::jsonb,
  '{"speak":"How many red stars can you see? Tap each star to count.","visual":{"type":"count","shape":"star","color":"red","count":1},"visualLabel":"1 red star","hint":"Count slowly: 1."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('count-the-objects', 'easy', 1, 'How many blue circles can you see?',
  '[{"label":"2"},{"label":"3"}]'::jsonb,
  '{"speak":"How many blue circles can you see?","visual":{"type":"count","shape":"circle","color":"blue","count":2},"visualLabel":"2 blue circles","hint":"Count together: 1, 2."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('count-the-objects', 'easy', 2, 'How many green squares can you see?',
  '[{"label":"2"},{"label":"3"}]'::jsonb,
  '{"speak":"How many green squares can you see?","visual":{"type":"count","shape":"square","color":"green","count":3},"visualLabel":"3 green squares","hint":"Count together: 1, 2, 3."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('count-the-objects', 'medium', 0, 'How many stars can you see?',
  '[{"label":"2"},{"label":"3"},{"label":"4"}]'::jsonb,
  '{"speak":"How many stars can you see?","visual":{"type":"count","shape":"star","color":"red","count":2},"visualLabel":"2 red stars","hint":"Touch each star once: 1, 2."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('count-the-objects', 'medium', 1, 'How many circles can you see?',
  '[{"label":"3"},{"label":"4"},{"label":"5"}]'::jsonb,
  '{"speak":"How many circles can you see?","visual":{"type":"count","shape":"circle","color":"blue","count":4},"visualLabel":"4 blue circles","hint":"Count left to right: 1, 2, 3, 4."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('count-the-objects', 'medium', 2, 'How many squares can you see?',
  '[{"label":"2"},{"label":"3"},{"label":"5"}]'::jsonb,
  '{"speak":"How many squares can you see?","visual":{"type":"count","shape":"square","color":"green","count":3},"visualLabel":"3 green squares","hint":"Count slowly: 1, 2, 3."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('count-the-objects', 'medium', 3, 'How many hearts can you see?',
  '[{"label":"4"},{"label":"5"},{"label":"6"}]'::jsonb,
  '{"speak":"How many hearts can you see?","visual":{"type":"count","shape":"heart","color":"red","count":5},"visualLabel":"5 red hearts","hint":"Like fingers on one hand: 5."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('count-the-objects', 'hard', 0, 'How many yellow stars can you see?',
  '[{"label":"4"},{"label":"5"},{"label":"6"},{"label":"7"}]'::jsonb,
  '{"speak":"How many yellow stars can you see?","visual":{"type":"count","shape":"star","color":"yellow","count":6},"visualLabel":"6 yellow stars","hint":"Count each row carefully: 6."}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('count-the-objects', 'hard', 1, 'How many orange triangles can you see?',
  '[{"label":"5"},{"label":"6"},{"label":"7"},{"label":"8"}]'::jsonb,
  '{"speak":"How many orange triangles can you see?","visual":{"type":"count","shape":"triangle","color":"orange","count":7},"visualLabel":"7 orange triangles","hint":"Count past 5: 6, 7."}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('count-the-objects', 'hard', 2, 'How many purple diamonds can you see?',
  '[{"label":"6"},{"label":"7"},{"label":"8"},{"label":"9"}]'::jsonb,
  '{"speak":"How many purple diamonds can you see?","visual":{"type":"count","shape":"diamond","color":"purple","count":8},"visualLabel":"8 purple diamonds","hint":"Take your time and count all 8."}'::jsonb,
  '{"answerIndex":2}'::jsonb),

-- 3. counting-coins (Indian rupee coins: ₹1, ₹2, ₹5, ₹10)
('counting-coins', 'easy', 0, 'How many rupees are here?',
  '[{"label":"₹2"},{"label":"₹5"}]'::jsonb,
  '{"speak":"How many rupees are here? Two 1 rupee coins.","visual":{"type":"coins","coins":[1,1]},"visualLabel":"Two 1 rupee coins","hint":"1 plus 1 makes 2 rupees."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('counting-coins', 'easy', 1, 'How many rupees is this coin worth?',
  '[{"label":"₹2"},{"label":"₹5"}]'::jsonb,
  '{"speak":"How many rupees is this coin worth? Look at the number 5 on the coin.","visual":{"type":"coins","coins":[5]},"visualLabel":"One 5 rupee coin","hint":"Read the big number on the coin: 5."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('counting-coins', 'easy', 2, 'How many rupees do these coins make?',
  '[{"label":"₹3"},{"label":"₹4"}]'::jsonb,
  '{"speak":"How many rupees do a 2 rupee coin and a 1 rupee coin make?","visual":{"type":"coins","coins":[2,1]},"visualLabel":"A 2 rupee coin and a 1 rupee coin","hint":"Start at 2 and count 1 more: 3."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('counting-coins', 'medium', 0, 'How many rupees do these coins make?',
  '[{"label":"₹2"},{"label":"₹3"},{"label":"₹5"}]'::jsonb,
  '{"speak":"How many rupees do two 1 rupee coins make?","visual":{"type":"coins","coins":[1,1]},"visualLabel":"Two 1 rupee coins","hint":"1 + 1 = ₹2."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('counting-coins', 'medium', 1, 'How many rupees do these coins make?',
  '[{"label":"₹4"},{"label":"₹5"},{"label":"₹7"}]'::jsonb,
  '{"speak":"How many rupees do a 2 rupee coin, a 2 rupee coin, and a 1 rupee coin make?","visual":{"type":"coins","coins":[2,2,1]},"visualLabel":"Two 2 rupee coins and one 1 rupee coin","hint":"2 + 2 = 4, and 1 more makes 5."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('counting-coins', 'medium', 2, 'How many rupees do these coins make?',
  '[{"label":"₹6"},{"label":"₹7"},{"label":"₹10"}]'::jsonb,
  '{"speak":"How many rupees do a 5 rupee coin and a 2 rupee coin make?","visual":{"type":"coins","coins":[5,2]},"visualLabel":"A 5 rupee coin and a 2 rupee coin","hint":"Start at 5 and count up 2: 6, 7."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('counting-coins', 'medium', 3, 'How many rupees do these coins make?',
  '[{"label":"₹8"},{"label":"₹10"},{"label":"₹12"}]'::jsonb,
  '{"speak":"How many rupees do two 5 rupee coins make?","visual":{"type":"coins","coins":[5,5]},"visualLabel":"Two 5 rupee coins","hint":"5 + 5 makes 10 rupees."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('counting-coins', 'hard', 0, 'Count all the rupee coins. What is the total?',
  '[{"label":"₹10"},{"label":"₹12"},{"label":"₹13"},{"label":"₹15"}]'::jsonb,
  '{"speak":"Count a 10 rupee coin and a 2 rupee coin together.","visual":{"type":"coins","coins":[10,2]},"visualLabel":"One 10 rupee coin and one 2 rupee coin","hint":"10 plus 2 makes 12 rupees."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('counting-coins', 'hard', 1, 'Count all the rupee coins. What is the total?',
  '[{"label":"₹12"},{"label":"₹15"},{"label":"₹16"},{"label":"₹17"}]'::jsonb,
  '{"speak":"Count a 10 rupee coin and a 5 rupee coin together.","visual":{"type":"coins","coins":[10,5]},"visualLabel":"One 10 rupee coin and one 5 rupee coin","hint":"10 plus 5 makes 15 rupees."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('counting-coins', 'hard', 2, 'Count all the rupee coins. What is the total?',
  '[{"label":"₹15"},{"label":"₹17"},{"label":"₹18"},{"label":"₹20"}]'::jsonb,
  '{"speak":"Count 10 rupees, 5 rupees, 2 rupees, and 1 rupee together.","visual":{"type":"coins","coins":[10,5,2,1]},"visualLabel":"A 10 rupee coin, 5 rupee coin, 2 rupee coin, and 1 rupee coin","hint":"10 + 5 = 15, plus 2 = 17, plus 1 = 18."}'::jsonb,
  '{"answerIndex":2}'::jsonb),

-- 4. typing-garden (typing)
('typing-garden', 'easy', 0, 'Letter Garden', '[]'::jsonb,
  '{"letters":["A","B","C","D","E","F"],"words":["CAT","SUN","BALL"]}'::jsonb,
  '{"letters":["A","B","C","D","E","F"],"words":["CAT","SUN","BALL"]}'::jsonb),
('typing-garden', 'medium', 0, 'Letter and Word Garden', '[]'::jsonb,
  '{"letters":["A","B","C","D","E","F","G","H"],"words":["CAT","SUN","BALL","FISH","APPLE","BOOK"]}'::jsonb,
  '{"letters":["A","B","C","D","E","F","G","H"],"words":["CAT","SUN","BALL","FISH","APPLE","BOOK"]}'::jsonb),
('typing-garden', 'hard', 0, 'Word Garden Challenge', '[]'::jsonb,
  '{"letters":["A","B","C","D","E","F","G","H","M","S","T","R"],"words":["APPLE","HOUSE","FLOWER","SCHOOL","GARDEN","FRIEND","HAPPY"]}'::jsonb,
  '{"letters":["A","B","C","D","E","F","G","H","M","S","T","R"],"words":["APPLE","HOUSE","FLOWER","SCHOOL","GARDEN","FRIEND","HAPPY"]}'::jsonb),

-- 5. match-the-shape (choice)
('match-the-shape', 'easy', 0, 'Which shape is the same as this one?',
  '[{"label":"Circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Star","visual":{"type":"shape","shape":"star","color":"blue"}}]'::jsonb,
  '{"speak":"Which shape is the same as the star?","visual":{"type":"shape","shape":"star","color":"blue"},"visualLabel":"A blue star","hint":"Look for the pointy points."}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('match-the-shape', 'easy', 1, 'Which shape is the same as this one?',
  '[{"label":"Triangle","visual":{"type":"shape","shape":"triangle","color":"green"}},{"label":"Square","visual":{"type":"shape","shape":"square","color":"green"}}]'::jsonb,
  '{"speak":"Which shape is the same as the triangle?","visual":{"type":"shape","shape":"triangle","color":"green"},"visualLabel":"A green triangle","hint":"A triangle has 3 corners."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('match-the-shape', 'medium', 0, 'Which shape is the same as this one?',
  '[{"label":"Circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Star","visual":{"type":"shape","shape":"star","color":"blue"}},{"label":"Square","visual":{"type":"shape","shape":"square","color":"blue"}}]'::jsonb,
  '{"speak":"Which shape is the same as the star?","visual":{"type":"shape","shape":"star","color":"blue"},"visualLabel":"A blue star"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('match-the-shape', 'medium', 1, 'Which shape is the same as this one?',
  '[{"label":"Triangle","visual":{"type":"shape","shape":"triangle","color":"green"}},{"label":"Diamond","visual":{"type":"shape","shape":"diamond","color":"green"}},{"label":"Heart","visual":{"type":"shape","shape":"heart","color":"green"}}]'::jsonb,
  '{"speak":"Which shape is the same as the triangle?","visual":{"type":"shape","shape":"triangle","color":"green"},"visualLabel":"A green triangle"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('match-the-shape', 'medium', 2, 'Which shape is the same as this one?',
  '[{"label":"Circle","visual":{"type":"shape","shape":"circle","color":"red"}},{"label":"Triangle","visual":{"type":"shape","shape":"triangle","color":"red"}},{"label":"Heart","visual":{"type":"shape","shape":"heart","color":"red"}}]'::jsonb,
  '{"speak":"Which shape is the same as the heart?","visual":{"type":"shape","shape":"heart","color":"red"},"visualLabel":"A red heart"}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('match-the-shape', 'medium', 3, 'Which shape is the same as this one?',
  '[{"label":"Rectangle","visual":{"type":"shape","shape":"rectangle","color":"orange"}},{"label":"Square","visual":{"type":"shape","shape":"square","color":"orange"}},{"label":"Diamond","visual":{"type":"shape","shape":"diamond","color":"orange"}}]'::jsonb,
  '{"speak":"Which shape is the same as the square?","visual":{"type":"shape","shape":"square","color":"orange"},"visualLabel":"An orange square"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('match-the-shape', 'hard', 0, 'Look closely at the shape, even if the colour changes!',
  '[{"label":"Rectangle","visual":{"type":"shape","shape":"rectangle","color":"green"}},{"label":"Square","visual":{"type":"shape","shape":"square","color":"blue"}},{"label":"Diamond","visual":{"type":"shape","shape":"diamond","color":"yellow"}},{"label":"Circle","visual":{"type":"shape","shape":"circle","color":"purple"}}]'::jsonb,
  '{"speak":"Find the rectangle shape, even with a different colour.","visual":{"type":"shape","shape":"rectangle","color":"orange"},"visualLabel":"An orange rectangle","hint":"A rectangle is longer than a square."}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('match-the-shape', 'hard', 1, 'Look closely at the shape, even if the colour changes!',
  '[{"label":"Square","visual":{"type":"shape","shape":"square","color":"red"}},{"label":"Triangle","visual":{"type":"shape","shape":"triangle","color":"purple"}},{"label":"Diamond","visual":{"type":"shape","shape":"diamond","color":"green"}},{"label":"Star","visual":{"type":"shape","shape":"star","color":"orange"}}]'::jsonb,
  '{"speak":"Find the diamond shape, even with a different colour.","visual":{"type":"shape","shape":"diamond","color":"blue"},"visualLabel":"A blue diamond","hint":"A diamond has four slanted sides."}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('match-the-shape', 'hard', 2, 'Look closely at the shape, even if the colour changes!',
  '[{"label":"Circle","visual":{"type":"shape","shape":"circle","color":"yellow"}},{"label":"Heart","visual":{"type":"shape","shape":"heart","color":"blue"}},{"label":"Star","visual":{"type":"shape","shape":"star","color":"red"}},{"label":"Square","visual":{"type":"shape","shape":"square","color":"green"}}]'::jsonb,
  '{"speak":"Find the heart shape!","visual":{"type":"shape","shape":"heart","color":"purple"},"visualLabel":"A purple heart"}'::jsonb,
  '{"answerIndex":1}'::jsonb),

-- 6. match-the-colour (choice)
('match-the-colour', 'easy', 0, 'Which colour matches this one?',
  '[{"label":"Blue","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Red","visual":{"type":"shape","shape":"circle","color":"red"}}]'::jsonb,
  '{"speak":"Which colour matches the red circle?","visual":{"type":"shape","shape":"circle","color":"red"},"visualLabel":"Red circle"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('match-the-colour', 'easy', 1, 'Which colour matches this one?',
  '[{"label":"Yellow","visual":{"type":"shape","shape":"circle","color":"yellow"}},{"label":"Purple","visual":{"type":"shape","shape":"circle","color":"purple"}}]'::jsonb,
  '{"speak":"Which colour matches the yellow circle?","visual":{"type":"shape","shape":"circle","color":"yellow"},"visualLabel":"Yellow circle"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('match-the-colour', 'medium', 0, 'Which colour is the same as this one?',
  '[{"label":"Blue","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Red","visual":{"type":"shape","shape":"circle","color":"red"}},{"label":"Yellow","visual":{"type":"shape","shape":"circle","color":"yellow"}}]'::jsonb,
  '{"speak":"Which colour is the same as red?","visual":{"type":"shape","shape":"circle","color":"red"},"visualLabel":"The colour red"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('match-the-colour', 'medium', 1, 'Which colour is the same as this one?',
  '[{"label":"Yellow","visual":{"type":"shape","shape":"circle","color":"yellow"}},{"label":"Purple","visual":{"type":"shape","shape":"circle","color":"purple"}},{"label":"Blue","visual":{"type":"shape","shape":"circle","color":"blue"}}]'::jsonb,
  '{"speak":"Which colour is the same as yellow?","visual":{"type":"shape","shape":"circle","color":"yellow"},"visualLabel":"The colour yellow"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('match-the-colour', 'medium', 2, 'Which colour is the same as this one?',
  '[{"label":"Blue","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Green","visual":{"type":"shape","shape":"circle","color":"green"}},{"label":"Purple","visual":{"type":"shape","shape":"circle","color":"purple"}}]'::jsonb,
  '{"speak":"Which colour is the same as green?","visual":{"type":"shape","shape":"circle","color":"green"},"visualLabel":"The colour green"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('match-the-colour', 'medium', 3, 'Which colour is the same as this one?',
  '[{"label":"Orange","visual":{"type":"shape","shape":"circle","color":"orange"}},{"label":"Yellow","visual":{"type":"shape","shape":"circle","color":"yellow"}},{"label":"Purple","visual":{"type":"shape","shape":"circle","color":"purple"}}]'::jsonb,
  '{"speak":"Which colour is the same as purple?","visual":{"type":"shape","shape":"circle","color":"purple"},"visualLabel":"The colour purple"}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('match-the-colour', 'hard', 0, 'Match the same colour even on a different shape!',
  '[{"label":"Red","visual":{"type":"shape","shape":"star","color":"red"}},{"label":"Orange","visual":{"type":"shape","shape":"star","color":"orange"}},{"label":"Yellow","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Blue","visual":{"type":"shape","shape":"star","color":"blue"}}]'::jsonb,
  '{"speak":"Match the orange colour, even though the shape changed.","visual":{"type":"shape","shape":"square","color":"orange"},"visualLabel":"An orange square"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('match-the-colour', 'hard', 1, 'Match the same colour even on a different shape!',
  '[{"label":"Blue","visual":{"type":"shape","shape":"diamond","color":"blue"}},{"label":"Green","visual":{"type":"shape","shape":"diamond","color":"green"}},{"label":"Purple","visual":{"type":"shape","shape":"diamond","color":"purple"}},{"label":"Red","visual":{"type":"shape","shape":"diamond","color":"red"}}]'::jsonb,
  '{"speak":"Match the purple colour.","visual":{"type":"shape","shape":"triangle","color":"purple"},"visualLabel":"A purple triangle"}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('match-the-colour', 'hard', 2, 'Match the same colour even on a different shape!',
  '[{"label":"Yellow","visual":{"type":"shape","shape":"heart","color":"yellow"}},{"label":"Orange","visual":{"type":"shape","shape":"heart","color":"orange"}},{"label":"Green","visual":{"type":"shape","shape":"heart","color":"green"}},{"label":"Blue","visual":{"type":"shape","shape":"heart","color":"blue"}}]'::jsonb,
  '{"speak":"Match the green colour.","visual":{"type":"shape","shape":"circle","color":"green"},"visualLabel":"A green circle"}'::jsonb,
  '{"answerIndex":2}'::jsonb),

-- 7. matching-pairs (pairs)
('matching-pairs', 'easy', 0, 'Match the 3 pairs', '[]'::jsonb,
  '{"pairs":[{"label":"Star","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Heart","visual":{"type":"shape","shape":"heart","color":"red"}},{"label":"Sun","visual":{"type":"icon","name":"sun"}}]}'::jsonb,
  '{"pairCount":3}'::jsonb),
('matching-pairs', 'medium', 0, 'Match the 4 shape pairs', '[]'::jsonb,
  '{"pairs":[{"label":"Star","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Heart","visual":{"type":"shape","shape":"heart","color":"red"}},{"label":"Circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Leaf","visual":{"type":"icon","name":"leaf"}}]}'::jsonb,
  '{"pairCount":4}'::jsonb),
('matching-pairs', 'hard', 0, 'Match all 6 picture pairs', '[]'::jsonb,
  '{"pairs":[{"label":"Star","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Heart","visual":{"type":"shape","shape":"heart","color":"red"}},{"label":"Circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Leaf","visual":{"type":"icon","name":"leaf"}},{"label":"Fish","visual":{"type":"icon","name":"fish"}},{"label":"Book","visual":{"type":"icon","name":"book"}}]}'::jsonb,
  '{"pairCount":6}'::jsonb),

-- 8. what-comes-next (choice)
('what-comes-next', 'easy', 0, 'What comes next in the pattern?',
  '[{"label":"Blue circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Orange square","visual":{"type":"shape","shape":"square","color":"orange"}}]'::jsonb,
  '{"speak":"Blue circle, orange square, blue circle... what comes next?","visual":{"type":"row","items":[{"type":"shape","shape":"circle","color":"blue"},{"type":"shape","shape":"square","color":"orange"},{"type":"shape","shape":"circle","color":"blue"},{"type":"text","text":"?"}]},"visualLabel":"Blue circle, orange square, blue circle, question mark"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('what-comes-next', 'easy', 1, 'What number comes next?',
  '[{"label":"3","visual":{"type":"text","text":"3"}},{"label":"5","visual":{"type":"text","text":"5"}}]'::jsonb,
  '{"speak":"1, 2... what number comes next?","visual":{"type":"row","items":[{"type":"text","text":"1"},{"type":"text","text":"2"},{"type":"text","text":"?"}]},"visualLabel":"1, 2, question mark"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-comes-next', 'medium', 0, 'What comes next in the pattern?',
  '[{"label":"Blue circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Orange square","visual":{"type":"shape","shape":"square","color":"orange"}},{"label":"Green triangle","visual":{"type":"shape","shape":"triangle","color":"green"}}]'::jsonb,
  '{"speak":"Blue circle, orange square, blue circle, orange square... what comes next?","visual":{"type":"row","items":[{"type":"shape","shape":"circle","color":"blue"},{"type":"shape","shape":"square","color":"orange"},{"type":"shape","shape":"circle","color":"blue"},{"type":"shape","shape":"square","color":"orange"},{"type":"text","text":"?"}]},"visualLabel":"Blue circle, orange square, blue circle, orange square, question mark"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-comes-next', 'medium', 1, 'What comes next in the pattern?',
  '[{"label":"Red heart","visual":{"type":"shape","shape":"heart","color":"red"}},{"label":"Yellow star","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Blue circle","visual":{"type":"shape","shape":"circle","color":"blue"}}]'::jsonb,
  '{"speak":"Yellow star, red heart, yellow star... what comes next?","visual":{"type":"row","items":[{"type":"shape","shape":"star","color":"yellow"},{"type":"shape","shape":"heart","color":"red"},{"type":"shape","shape":"star","color":"yellow"},{"type":"text","text":"?"}]},"visualLabel":"Yellow star, red heart, yellow star, question mark"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-comes-next', 'medium', 2, 'What number comes next?',
  '[{"label":"4","visual":{"type":"text","text":"4"}},{"label":"5","visual":{"type":"text","text":"5"}},{"label":"2","visual":{"type":"text","text":"2"}}]'::jsonb,
  '{"speak":"1, 2, 3... what number comes next?","visual":{"type":"row","items":[{"type":"text","text":"1"},{"type":"text","text":"2"},{"type":"text","text":"3"},{"type":"text","text":"?"}]},"visualLabel":"1, 2, 3, question mark"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-comes-next', 'medium', 3, 'What comes next in the pattern?',
  '[{"label":"Purple circle","visual":{"type":"shape","shape":"circle","color":"purple"}},{"label":"Blue circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Yellow circle","visual":{"type":"shape","shape":"circle","color":"yellow"}}]'::jsonb,
  '{"speak":"Green square, purple circle, green square... what comes next?","visual":{"type":"row","items":[{"type":"shape","shape":"square","color":"green"},{"type":"shape","shape":"circle","color":"purple"},{"type":"shape","shape":"square","color":"green"},{"type":"text","text":"?"}]},"visualLabel":"Green square, purple circle, green square, question mark"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-comes-next', 'hard', 0, 'What comes next in this three-part pattern?',
  '[{"label":"Red heart","visual":{"type":"shape","shape":"heart","color":"red"}},{"label":"Blue circle","visual":{"type":"shape","shape":"circle","color":"blue"}},{"label":"Yellow star","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Green square","visual":{"type":"shape","shape":"square","color":"green"}}]'::jsonb,
  '{"speak":"Blue circle, yellow star, red heart, blue circle, yellow star... what comes next?","visual":{"type":"row","items":[{"type":"shape","shape":"circle","color":"blue"},{"type":"shape","shape":"star","color":"yellow"},{"type":"shape","shape":"heart","color":"red"},{"type":"shape","shape":"circle","color":"blue"},{"type":"shape","shape":"star","color":"yellow"},{"type":"text","text":"?"}]},"visualLabel":"Blue circle, yellow star, red heart, blue circle, yellow star, question mark"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-comes-next', 'hard', 1, 'Count by 2s. What number comes next?',
  '[{"label":"6","visual":{"type":"text","text":"6"}},{"label":"8","visual":{"type":"text","text":"8"}},{"label":"7","visual":{"type":"text","text":"7"}},{"label":"10","visual":{"type":"text","text":"10"}}]'::jsonb,
  '{"speak":"2, 4, 6... what comes next when counting by twos?","visual":{"type":"row","items":[{"type":"text","text":"2"},{"type":"text","text":"4"},{"type":"text","text":"6"},{"type":"text","text":"?"}]},"visualLabel":"2, 4, 6, question mark","hint":"Add 2 to 6."}'::jsonb,
  '{"answerIndex":1}'::jsonb),

-- 9. remember-the-sequence (sequence)
('remember-the-sequence', 'easy', 0, 'Look at these 2 pictures, then put them back in the same order.', '[]'::jsonb,
  '{"sequencePreview":[{"label":"Sun","visual":{"type":"icon","name":"sun"}},{"label":"Apple","visual":{"type":"icon","name":"apple"}}],"choices":[{"label":"Sun","visual":{"type":"icon","name":"sun"}},{"label":"Apple","visual":{"type":"icon","name":"apple"}},{"label":"Book","visual":{"type":"icon","name":"book"}}]}'::jsonb,
  '{"sequence":["Sun","Apple"]}'::jsonb),
('remember-the-sequence', 'medium', 0, 'Look at these 3 pictures, then tap them in the same order.', '[]'::jsonb,
  '{"sequencePreview":[{"label":"Sun","visual":{"type":"icon","name":"sun"}},{"label":"Fish","visual":{"type":"icon","name":"fish"}},{"label":"Leaf","visual":{"type":"icon","name":"leaf"}}],"choices":[{"label":"Sun","visual":{"type":"icon","name":"sun"}},{"label":"Fish","visual":{"type":"icon","name":"fish"}},{"label":"Leaf","visual":{"type":"icon","name":"leaf"}},{"label":"Ball","visual":{"type":"icon","name":"ball"}}]}'::jsonb,
  '{"sequence":["Sun","Fish","Leaf"]}'::jsonb),
('remember-the-sequence', 'hard', 0, 'Look closely at all 4 pictures, then tap them in the same order.', '[]'::jsonb,
  '{"sequencePreview":[{"label":"Book","visual":{"type":"icon","name":"book"}},{"label":"Star","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Cup","visual":{"type":"icon","name":"cup"}},{"label":"House","visual":{"type":"icon","name":"house"}}],"choices":[{"label":"Book","visual":{"type":"icon","name":"book"}},{"label":"Star","visual":{"type":"shape","shape":"star","color":"yellow"}},{"label":"Cup","visual":{"type":"icon","name":"cup"}},{"label":"House","visual":{"type":"icon","name":"house"}},{"label":"Apple","visual":{"type":"icon","name":"apple"}}]}'::jsonb,
  '{"sequence":["Book","Star","Cup","House"]}'::jsonb),

-- 10. how-do-i-feel (choice)
('how-do-i-feel', 'easy', 0, 'How does this face feel?',
  '[{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Sad","visual":{"type":"face","mood":"sad"}}]'::jsonb,
  '{"speak":"Look at the smile. How does this face feel?","visual":{"type":"face","mood":"happy"},"visualLabel":"A smiling happy face"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('how-do-i-feel', 'easy', 1, 'How does this face feel?',
  '[{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Sad","visual":{"type":"face","mood":"sad"}}]'::jsonb,
  '{"speak":"How does this face feel?","visual":{"type":"face","mood":"sad"},"visualLabel":"A sad face"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('how-do-i-feel', 'medium', 0, 'How does this face feel?',
  '[{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Sad","visual":{"type":"face","mood":"sad"}},{"label":"Tired","visual":{"type":"face","mood":"tired"}}]'::jsonb,
  '{"speak":"How does this face feel?","visual":{"type":"face","mood":"sad"},"visualLabel":"A face turning down its mouth"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('how-do-i-feel', 'medium', 1, 'How does this face feel?',
  '[{"label":"Angry","visual":{"type":"face","mood":"angry"}},{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Tired","visual":{"type":"face","mood":"tired"}}]'::jsonb,
  '{"speak":"How does this face feel?","visual":{"type":"face","mood":"angry"},"visualLabel":"A face with furrowed eyebrows"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('how-do-i-feel', 'medium', 2, 'Which face looks happy?',
  '[{"label":"Sad","visual":{"type":"face","mood":"sad"}},{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Angry","visual":{"type":"face","mood":"angry"}}]'::jsonb,
  '{"speak":"Which face looks happy?"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('how-do-i-feel', 'medium', 3, 'Which face looks tired?',
  '[{"label":"Tired","visual":{"type":"face","mood":"tired"}},{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Angry","visual":{"type":"face","mood":"angry"}}]'::jsonb,
  '{"speak":"Which face looks tired?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('how-do-i-feel', 'hard', 0, 'Your toy falls and breaks. How might you feel?',
  '[{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Sad","visual":{"type":"face","mood":"sad"}},{"label":"Tired","visual":{"type":"face","mood":"tired"}},{"label":"Calm","visual":{"type":"icon","name":"leaf"}}]'::jsonb,
  '{"speak":"Your toy falls and breaks. How might you feel?"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('how-do-i-feel', 'hard', 1, 'It is late after a long busy day. How do you feel?',
  '[{"label":"Tired","visual":{"type":"face","mood":"tired"}},{"label":"Angry","visual":{"type":"face","mood":"angry"}},{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Hungry","visual":{"type":"icon","name":"apple"}}]'::jsonb,
  '{"speak":"It is late after a long busy day. How do you feel?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('how-do-i-feel', 'hard', 2, 'A friend shares a snack with you. How do you feel?',
  '[{"label":"Angry","visual":{"type":"face","mood":"angry"}},{"label":"Sad","visual":{"type":"face","mood":"sad"}},{"label":"Happy","visual":{"type":"face","mood":"happy"}},{"label":"Tired","visual":{"type":"face","mood":"tired"}}]'::jsonb,
  '{"speak":"A friend shares a snack with you. How do you feel?"}'::jsonb,
  '{"answerIndex":2}'::jsonb),

-- 11. what-do-i-need (choice)
('what-do-i-need', 'easy', 0, 'You feel thirsty. What do you need?',
  '[{"label":"A drink","visual":{"type":"icon","name":"cup"}},{"label":"A bed","visual":{"type":"icon","name":"bed"}}]'::jsonb,
  '{"speak":"You feel thirsty. What do you need?","visual":{"type":"icon","name":"cup"},"visualLabel":"A drinking cup"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-do-i-need', 'easy', 1, 'You feel hungry. What do you need?',
  '[{"label":"A drink","visual":{"type":"icon","name":"cup"}},{"label":"Some food","visual":{"type":"icon","name":"apple"}}]'::jsonb,
  '{"speak":"You feel hungry. What do you need?","visual":{"type":"icon","name":"apple"},"visualLabel":"An apple"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('what-do-i-need', 'medium', 0, 'You feel thirsty. What do you need?',
  '[{"label":"A drink","visual":{"type":"icon","name":"cup"}},{"label":"Some food","visual":{"type":"icon","name":"apple"}},{"label":"A rest","visual":{"type":"icon","name":"bed"}}]'::jsonb,
  '{"speak":"You feel thirsty. What do you need?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-do-i-need', 'medium', 1, 'You feel hungry. What do you need?',
  '[{"label":"A drink","visual":{"type":"icon","name":"cup"}},{"label":"Some food","visual":{"type":"icon","name":"apple"}},{"label":"A rest","visual":{"type":"icon","name":"bed"}}]'::jsonb,
  '{"speak":"You feel hungry. What do you need?"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('what-do-i-need', 'medium', 2, 'You feel tired. What do you need?',
  '[{"label":"A drink","visual":{"type":"icon","name":"cup"}},{"label":"Some food","visual":{"type":"icon","name":"apple"}},{"label":"A rest","visual":{"type":"icon","name":"bed"}}]'::jsonb,
  '{"speak":"You feel tired. What do you need?"}'::jsonb,
  '{"answerIndex":2}'::jsonb),
('what-do-i-need', 'medium', 3, 'You do not understand something. What can you ask for?',
  '[{"label":"Help","visual":{"type":"icon","name":"hand"}},{"label":"A drink","visual":{"type":"icon","name":"cup"}},{"label":"Some food","visual":{"type":"icon","name":"apple"}}]'::jsonb,
  '{"speak":"You do not understand something. What can you ask for?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-do-i-need', 'hard', 0, 'A puzzle is tricky and you feel stuck. What is a good choice?',
  '[{"label":"Ask a teacher for help","visual":{"type":"icon","name":"hand"}},{"label":"Hide the pieces","visual":{"type":"icon","name":"book"}},{"label":"Skip lunch","visual":{"type":"icon","name":"apple"}},{"label":"Go to sleep now","visual":{"type":"icon","name":"bed"}}]'::jsonb,
  '{"speak":"A puzzle is tricky and you feel stuck. What is a good choice?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-do-i-need', 'hard', 1, 'After running outside on a hot day, your mouth feels dry. What helps first?',
  '[{"label":"Drink clean water","visual":{"type":"icon","name":"cup"}},{"label":"Wear a heavy coat","visual":{"type":"icon","name":"coat"}},{"label":"Read a long book","visual":{"type":"icon","name":"book"}},{"label":"Open an umbrella","visual":{"type":"icon","name":"umbrella"}}]'::jsonb,
  '{"speak":"After running outside on a hot day, your mouth feels dry. What helps first?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),

-- 12. morning-routine (order) -- NOTE: options_json stays sorted alphabetically so server order is not leaked
('morning-routine', 'easy', 0, 'Put these 3 morning steps in order',
  '[{"label":"Eat breakfast","visual":{"type":"icon","name":"apple"}},{"label":"Get dressed","visual":{"type":"icon","name":"shirt"}},{"label":"Wake up","visual":{"type":"icon","name":"sun"}}]'::jsonb,
  '{"stepCount":3}'::jsonb,
  '{"orderedLabels":["Wake up","Get dressed","Eat breakfast"]}'::jsonb),
('morning-routine', 'medium', 0, 'Put all 4 morning steps in order',
  '[{"label":"Eat breakfast","visual":{"type":"icon","name":"apple"}},{"label":"Get dressed","visual":{"type":"icon","name":"shirt"}},{"label":"Go to school","visual":{"type":"icon","name":"book"}},{"label":"Wake up","visual":{"type":"icon","name":"sun"}}]'::jsonb,
  '{"stepCount":4}'::jsonb,
  '{"orderedLabels":["Wake up","Get dressed","Eat breakfast","Go to school"]}'::jsonb),
('morning-routine', 'hard', 0, 'Put all 5 morning steps in order',
  '[{"label":"Brush teeth","visual":{"type":"icon","name":"cup"}},{"label":"Eat breakfast","visual":{"type":"icon","name":"apple"}},{"label":"Get dressed","visual":{"type":"icon","name":"shirt"}},{"label":"Go to school","visual":{"type":"icon","name":"book"}},{"label":"Wake up","visual":{"type":"icon","name":"sun"}}]'::jsonb,
  '{"stepCount":5}'::jsonb,
  '{"orderedLabels":["Wake up","Brush teeth","Get dressed","Eat breakfast","Go to school"]}'::jsonb),

-- 13. what-should-i-wear (choice)
('what-should-i-wear', 'easy', 0, 'It is cold outside. What should you wear?',
  '[{"label":"Warm coat","visual":{"type":"icon","name":"coat"}},{"label":"T-shirt","visual":{"type":"icon","name":"shirt"}}]'::jsonb,
  '{"speak":"It is very cold outside. What should you wear?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-should-i-wear', 'easy', 1, 'It is raining. What helps you stay dry?',
  '[{"label":"Umbrella","visual":{"type":"icon","name":"umbrella"}},{"label":"T-shirt","visual":{"type":"icon","name":"shirt"}}]'::jsonb,
  '{"speak":"It is raining. What helps you stay dry?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-should-i-wear', 'medium', 0, 'It is very cold outside. What should you wear?',
  '[{"label":"Warm coat","visual":{"type":"icon","name":"coat"}},{"label":"T-shirt","visual":{"type":"icon","name":"shirt"}},{"label":"Umbrella","visual":{"type":"icon","name":"umbrella"}}]'::jsonb,
  '{"speak":"It is very cold outside. What should you wear?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-should-i-wear', 'medium', 1, 'It is very hot. What is best to wear?',
  '[{"label":"Warm coat","visual":{"type":"icon","name":"coat"}},{"label":"T-shirt","visual":{"type":"icon","name":"shirt"}}]'::jsonb,
  '{"speak":"It is very hot. What is best to wear?"}'::jsonb,
  '{"answerIndex":1}'::jsonb),
('what-should-i-wear', 'medium', 2, 'It is raining. What helps you stay dry?',
  '[{"label":"Umbrella","visual":{"type":"icon","name":"umbrella"}},{"label":"T-shirt","visual":{"type":"icon","name":"shirt"}}]'::jsonb,
  '{"speak":"It is raining. What helps you stay dry?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-should-i-wear', 'hard', 0, 'The morning is chilly and windy before school. What keeps you warmest?',
  '[{"label":"Warm coat","visual":{"type":"icon","name":"coat"}},{"label":"Light T-shirt","visual":{"type":"icon","name":"shirt"}},{"label":"Sunglasses","visual":{"type":"icon","name":"sun"}},{"label":"Drinking cup","visual":{"type":"icon","name":"cup"}}]'::jsonb,
  '{"speak":"The morning is chilly and windy before school. What keeps you warmest?"}'::jsonb,
  '{"answerIndex":0}'::jsonb),
('what-should-i-wear', 'hard', 1, 'Heavy rain falls on your walk home. Which item protects you from the rain?',
  '[{"label":"Umbrella","visual":{"type":"icon","name":"umbrella"}},{"label":"T-shirt","visual":{"type":"icon","name":"shirt"}},{"label":"Book","visual":{"type":"icon","name":"book"}},{"label":"Ball","visual":{"type":"icon","name":"ball"}}]'::jsonb,
  '{"speak":"Heavy rain falls on your walk home. Which item protects you from the rain?"}'::jsonb,
  '{"answerIndex":0}'::jsonb);

-- Upgrade get_activity_questions to merge metadata_json (excluding answer_payload).
create or replace function public.get_activity_questions(
  p_activity_id text,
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
  v_difficulty text;
  v_catalog public.activity_catalog;
  v_questions jsonb;
begin
  if not public.can_manage_student(p_student_id)
     and not public.is_valid_practice_session(p_student_id, p_practice_token) then
    raise exception 'A valid student session or teacher permission is required.';
  end if;

  select * into v_catalog
  from public.activity_catalog c
  where c.activity_id = p_activity_id and c.is_active;
  if not found then raise exception 'Unknown learning activity.'; end if;

  select s.difficulty into v_difficulty
  from public.students s where s.id = p_student_id and s.is_active;
  if not found then raise exception 'The student profile is not active.'; end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'question_index', k.question_index,
        'prompt', k.prompt,
        'options', k.options_json,
        'metadata', k.metadata_json
      ) order by k.question_index
    ),
    '[]'::jsonb
  )
  into v_questions
  from public.activity_answer_keys k
  where k.activity_id = p_activity_id
    and k.difficulty = v_difficulty;

  return jsonb_build_object(
    'activity_id', v_catalog.activity_id,
    'category', v_catalog.category,
    'activity_type', v_catalog.activity_type,
    'sequence_order', v_catalog.sequence_order,
    'difficulty', v_difficulty,
    'questions', v_questions
  );
end
$$;

-- Upgrade check_question_answer to support choice, order, and sequence steps securely.
create or replace function public.check_question_answer(
  p_student_id uuid,
  p_activity_id text,
  p_question_index integer,
  p_answer jsonb,
  p_practice_token text default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_difficulty text;
  v_catalog public.activity_catalog;
  v_key public.activity_answer_keys;
  v_step_idx integer;
begin
  if not public.can_manage_student(p_student_id)
     and not public.is_valid_practice_session(p_student_id, p_practice_token) then
    raise exception 'A valid student session or teacher permission is required.';
  end if;

  select * into v_catalog
  from public.activity_catalog c
  where c.activity_id = p_activity_id and c.is_active;
  if not found then raise exception 'Unknown learning activity.'; end if;

  select s.difficulty into v_difficulty
  from public.students s where s.id = p_student_id and s.is_active;
  if not found then raise exception 'The student profile is not active.'; end if;

  if v_catalog.activity_type = 'choice' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id
      and k.difficulty = v_difficulty
      and k.question_index = p_question_index;
    if not found then raise exception 'Activity question was not found.'; end if;

    return (p_answer ? 'selectedIndex')
      and (p_answer ->> 'selectedIndex') ~ '^\d+$'
      and ((p_answer ->> 'selectedIndex')::integer = (v_key.answer_payload ->> 'answerIndex')::integer);
  elsif v_catalog.activity_type = 'order' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id
      and k.difficulty = v_difficulty
      and k.question_index = 0;
    if not found then raise exception 'Activity question was not found.'; end if;
    v_step_idx := greatest(0, p_question_index);
    return (p_answer ->> 'label') = (v_key.answer_payload -> 'orderedLabels' ->> v_step_idx);
  elsif v_catalog.activity_type = 'sequence' then
    select * into v_key
    from public.activity_answer_keys k
    where k.activity_id = p_activity_id
      and k.difficulty = v_difficulty
      and k.question_index = 0;
    if not found then raise exception 'Activity question was not found.'; end if;
    v_step_idx := greatest(0, p_question_index);
    return (p_answer ->> 'label') = (v_key.answer_payload -> 'sequence' ->> v_step_idx);
  end if;

  return false;
end
$$;

revoke all on function public.get_activity_questions(text, uuid, text) from public;
grant execute on function public.get_activity_questions(text, uuid, text) to anon, authenticated;
revoke all on function public.check_question_answer(uuid, text, integer, jsonb, text) from public;
grant execute on function public.check_question_answer(uuid, text, integer, jsonb, text) to anon, authenticated;

commit;
