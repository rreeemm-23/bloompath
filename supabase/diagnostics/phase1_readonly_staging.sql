-- BloomPath Phase 1 staging inspection only.
-- Run each SELECT separately in the staging SQL Editor. This file contains no writes.

-- 1. Physical relation existence and current PostgREST schema setting.
select current_database() as database_name,
       current_setting('pgrst.db_schemas', true) as configured_api_schemas,
       to_regclass('public.profiles') as profiles,
       to_regclass('public.students') as students,
       to_regclass('public.student_access') as student_access,
       to_regclass('public.progress') as progress,
       to_regclass('public.invite_codes') as invite_codes,
       to_regclass('public.teacher_applications') as teacher_applications,
       to_regclass('public.teacher_classrooms') as teacher_classrooms,
       to_regclass('public.student_credentials') as student_credentials,
       to_regclass('public.student_practice_sessions') as student_practice_sessions,
       to_regclass('public.activity_catalog') as activity_catalog,
       to_regclass('public.activity_answer_keys') as activity_answer_keys,
       to_regclass('supabase_migrations.schema_migrations') as migration_history;

-- 2. Columns, defaults, and nullability for the Phase 1 schema.
select table_name, column_name, data_type, udt_name, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name in (
    'profiles', 'students', 'student_access', 'progress', 'invite_codes',
    'teacher_applications', 'teacher_classrooms', 'student_credentials',
    'classroom_code_rate_limits', 'student_practice_sessions', 'learning_sessions',
    'activity_catalog', 'activity_answer_keys', 'activity_question_attempts', 'student_reviews'
  )
order by table_name, ordinal_position;

-- 3. Constraints and indexes for those tables.
select n.nspname as schema_name, c.relname as table_name,
       con.conname as object_name, 'constraint' as object_type,
       pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'profiles', 'students', 'student_access', 'progress', 'invite_codes',
    'teacher_applications', 'teacher_classrooms', 'student_credentials',
    'student_practice_sessions', 'learning_sessions', 'activity_catalog',
    'activity_answer_keys', 'activity_question_attempts', 'student_reviews'
  )
union all
select schemaname, tablename, indexname, 'index', indexdef
from pg_indexes
where schemaname = 'public'
  and tablename in (
    'profiles', 'students', 'student_access', 'progress', 'invite_codes',
    'teacher_applications', 'teacher_classrooms', 'student_credentials',
    'student_practice_sessions', 'learning_sessions', 'activity_catalog',
    'activity_answer_keys', 'activity_question_attempts', 'student_reviews'
  )
order by schema_name, table_name, object_type, object_name;

-- 4. RLS enabled/forced state, policies, and table grants. No row data is read.
select n.nspname as schema_name, c.relname as table_name,
       c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p')
  and c.relname in (
    'profiles', 'students', 'student_access', 'progress', 'invite_codes',
    'teacher_applications', 'teacher_classrooms', 'student_credentials',
    'classroom_code_rate_limits', 'student_practice_sessions', 'learning_sessions',
    'activity_catalog', 'activity_answer_keys', 'activity_question_attempts', 'student_reviews'
  )
order by c.relname;

select schemaname, tablename, policyname, permissive, roles, cmd,
       qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'profiles', 'students', 'student_access', 'progress', 'invite_codes',
    'teacher_applications', 'teacher_classrooms', 'student_credentials',
    'classroom_code_rate_limits', 'student_practice_sessions', 'learning_sessions',
    'activity_catalog', 'activity_answer_keys', 'activity_question_attempts', 'student_reviews'
  )
order by tablename, policyname;

select table_schema, table_name, grantee, privilege_type, is_grantable
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in (
    'profiles', 'students', 'student_access', 'progress', 'invite_codes',
    'teacher_applications', 'teacher_classrooms', 'student_credentials',
    'classroom_code_rate_limits', 'student_practice_sessions', 'learning_sessions',
    'activity_catalog', 'activity_answer_keys', 'activity_question_attempts', 'student_reviews'
  )
order by table_name, grantee, privilege_type;

-- 5. User-defined triggers on relevant tables.
select n.nspname as schema_name, c.relname as table_name, t.tgname as trigger_name,
       pg_get_triggerdef(t.oid, true) as definition
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal
  and n.nspname in ('auth', 'public')
  and c.relname in (
    'users', 'profiles', 'students', 'student_access', 'progress',
    'invite_codes', 'student_practice_sessions'
  )
order by n.nspname, c.relname, t.tgname;

-- 6. BloomPath function signatures, grants, and definitions.
select n.nspname as schema_name,
       p.proname as function_name,
       pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_function_result(p.oid) as result_type,
       p.prosecdef as security_definer,
       p.proacl as acl,
       pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'is_approved_teacher', 'can_manage_student', 'create_student_at_desk',
    'archive_student', 'delete_student', 'remove_student_access',
    'rotate_teacher_classroom_code', 'lookup_classroom_roster',
    'login_student_with_secret', 'start_student_practice',
    'is_valid_practice_session', 'get_student_practice_profile',
    'get_student_practice_progress', 'get_activity_questions',
    'check_question_answer', 'submit_activity_attempt',
    'bloompath_handle_new_auth_user'
  )
order by p.proname, pg_get_function_identity_arguments(p.oid);

-- 7. Existing teacher account repair state, returned as booleans/role only.
-- Run only if profiles.account_role and teacher_applications exist.
-- Identity predicate matches the existing local repair migration; no credentials are read.
select exists (
         select 1 from auth.users u
         where u.id = 'ad08ac6c-275e-4f0b-85d5-9904fa126e8e'::uuid
           and lower(u.email) = lower('teacher.demo@bloompath.test')
           and u.email_confirmed_at is not null
       ) as expected_auth_identity_confirmed,
       exists (
         select 1 from public.profiles p
         where p.id = 'ad08ac6c-275e-4f0b-85d5-9904fa126e8e'::uuid
       ) as profile_exists,
       (select p.account_role from public.profiles p
        where p.id = 'ad08ac6c-275e-4f0b-85d5-9904fa126e8e'::uuid
        limit 1) as account_role,
       exists (
         select 1 from public.teacher_applications ta
         where ta.user_id = 'ad08ac6c-275e-4f0b-85d5-9904fa126e8e'::uuid
           and ta.status = 'approved'
       ) as teacher_approved;

-- 8. Run only after query 1 confirms migration_history is present.
select version, name
from supabase_migrations.schema_migrations
order by version;
