import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migrationPath = "supabase/migrations/20260404000001_bloompath_security_and_rpc.sql";
const schemaMigrationPath = "supabase/migrations/20260404000000_bloompath_schema.sql";
const roleMigrationPath = "supabase/migrations/20261125000000_teacher_management_and_student_sessions.sql";
const sessionEndMigrationPath = "supabase/migrations/20261125120000_guard_student_learning_session_end.sql";
const authProfileTriggerMigrationPath = "supabase/migrations/20261125133000_install_auth_user_profile_trigger.sql";
const phase1MigrationPath = "supabase/migrations/20261127000000_phase1_security_capacity_and_integrity.sql";
const practiceSessionHardeningPath = "supabase/migrations/20261203000000_practice_session_access_hardening.sql";
const invitationSerializationPath = "supabase/migrations/20261203010000_serialize_invitation_ownership_changes.sql";
const selfServiceTeacherPath = "supabase/migrations/20261204000000_self_service_teacher_classroom_capacity.sql";
const accountRolePath = "supabase/migrations/20261204010000_persist_account_roles.sql";
const teacherHardeningPath = "supabase/migrations/20261209000000_teacher_ownership_and_atomic_student_creation.sql";
const parentLinkPath = "supabase/migrations/20261209010000_secure_teacher_parent_link.sql";
const demoTeacherRoleRepairPath = "supabase/migrations/20261210010000_repair_demo_teacher_role_and_auth_trigger.sql";
const dailyTimeLimitPath = "supabase/migrations/20261210000000_teacher_controlled_daily_time_limit.sql";
const parentAccountFunctionPath = "supabase/functions/create-parent-account/index.ts";

describe("database migration security contract", () => {
  it("uses a fixed search_path for every SECURITY DEFINER function", async () => {
    const sql = await readFile(migrationPath, "utf8");
    const definerCount = (sql.match(/\bsecurity definer\b/gi) || []).length;
    const fixedPathCount = (sql.match(/\bsecurity definer\s+set search_path\s*=/gi) || []).length;
    expect(definerCount).toBeGreaterThan(0);
    expect(fixedPathCount).toBe(definerCount);
  });

  it("installs the existing Auth profile trigger without recreating functions or changing access controls", async () => {
    const schema = await readFile(schemaMigrationPath, "utf8");
    const migration = await readFile(authProfileTriggerMigrationPath, "utf8");
    const functionStart = schema.indexOf("create or replace function public.bloompath_handle_new_auth_user()");
    const functionEnd = schema.indexOf("\n$$;", functionStart);
    const profileFunction = schema.slice(functionStart, functionEnd);

    expect(functionStart).toBeGreaterThanOrEqual(0);
    expect(profileFunction).toMatch(/returns trigger[\s\S]*insert into public\.profiles \(id, full_name\)/i);
    expect(profileFunction).toMatch(/on conflict \(id\) do nothing/i);
    expect(migration).toMatch(/begin;[\s\S]*to_regprocedure\('public\.bloompath_handle_new_auth_user\(\)'\)[\s\S]*drop trigger if exists bloompath_on_auth_user_created on auth\.users;[\s\S]*create trigger bloompath_on_auth_user_created\s+after insert on auth\.users\s+for each row execute function public\.bloompath_handle_new_auth_user\(\);[\s\S]*commit;/i);
    expect(migration).not.toMatch(/\bcreate\s+(?:or replace\s+)?function\b/i);
    expect(migration).not.toMatch(/\b(?:create|alter|drop)\s+table\b|\bcreate\s+policy\b|\benable\s+row\s+level\s+security\b/i);
  });

  it("keeps RLS enabled and removes broad direct grants", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).not.toMatch(/disable\s+row\s+level\s+security/i);
    expect(sql).toMatch(/revoke all privileges on table[\s\S]*from public, anon, authenticated/i);
    expect(sql).toMatch(/to_regprocedure\('public\.rls_auto_enable\(\)'\)[\s\S]*revoke all on function %s from public, anon, authenticated/i);
    expect(sql).toMatch(/bloompath_students_select_accessible/);
    expect(sql).toMatch(/bloompath_progress_select_accessible/);
    expect(sql).toMatch(/bloompath_student_access_select_related/);
  });

  it("uses a parent practice capability and approved-teacher checks instead of direct progress writes", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toMatch(/public\.is_approved_teacher\(auth\.uid\(\)\)/);
    expect(sql).toMatch(/public\.student_practice_sessions/);
    expect(sql).toMatch(/public\.can_view_student\(p_student_id\)/);
    expect(sql).toMatch(/from public, anon[\s\S]*save_progress/);
  });

  it("prevents teacher ownership and removes old assignments on ownership changes", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toMatch(/function public\.create_student[\s\S]*Approved teachers cannot create student profiles/);
    expect(sql).toMatch(/function public\.accept_ownership_transfer[\s\S]*Approved teachers cannot become student owners/);
    expect(sql).toMatch(/delete from public\.student_access\s+where student_id = v_transfer\.student_id;/);
    expect(sql).toMatch(/delete from public\.student_access\s+where student_id = p_student_id;/);
  });

  it("serializes ownership transfers and invalidates every other outstanding code", async () => {
    const sql = await readFile(migrationPath, "utf8");
    const requestStart = sql.indexOf("create or replace function public.request_ownership_transfer");
    const acceptStart = sql.indexOf("create or replace function public.accept_ownership_transfer");
    const cancelStart = sql.indexOf("create or replace function public.cancel_ownership_transfer");
    const request = sql.slice(requestStart, acceptStart);
    const accept = sql.slice(acceptStart, cancelStart);

    expect(request).toMatch(/s\.owner_id = auth\.uid\(\)[\s\S]*s\.is_active[\s\S]*for update/i);
    expect(accept).toMatch(/p_code_hash is null or p_code_hash !~ '\^\[0-9a-f\]\{64\}\$'/);
    expect(accept).toMatch(/perform 1 from public\.students s where s\.id = v_student_id for update/i);
    expect(accept).toMatch(/and s\.is_active/);
    expect(accept).toMatch(/where student_id = v_transfer\.student_id\s+and id <> v_transfer\.id\s+and accepted_at is null\s+and revoked_at is null/i);
  });

  it("documents operator-only admin bootstrap and protects student ownership on account deletion", async () => {
    const sql = await readFile(migrationPath, "utf8");
    const schema = await readFile(schemaMigrationPath, "utf8");
    const setup = await readFile("supabase/README.md", "utf8");

    expect(sql).not.toMatch(/insert\s+into public\.platform_admins/i);
    expect(sql).toMatch(/revoke all privileges on table[\s\S]*public\.platform_admins[\s\S]*from public, anon, authenticated/i);
    expect(schema).toMatch(/'public', 'students', 'owner_id', 'public', 'profiles', 'id', 'RESTRICT'/);
    expect(setup).toMatch(/trusted project-owner SQL Editor session/i);
    expect(setup).toMatch(/REPLACE_WITH_VERIFIED_AUTH_UUID/);
    expect(setup).toMatch(/migration versions run from April through December 2026[\s\S]*migration history/i);
    expect(setup).toMatch(/do not apply anything to the live database without explicit approval/i);
  });

  it("restricts student management to approved teachers and deletes related records transactionally", async () => {
    const sql = await readFile(roleMigrationPath, "utf8");
    const baseline = await readFile(migrationPath, "utf8");
    const hasAccess = sql.slice(
      sql.indexOf("create or replace function public.has_student_access"),
      sql.indexOf("create or replace function public.can_manage_student")
    );
    const canManage = sql.slice(
      sql.indexOf("create or replace function public.can_manage_student"),
      sql.indexOf("create or replace function public.create_student")
    );
    const createStudent = sql.slice(
      sql.indexOf("create or replace function public.create_student"),
      sql.indexOf("create or replace function public.archive_student")
    );
    const archiveStudent = sql.slice(
      sql.indexOf("create or replace function public.archive_student"),
      sql.indexOf("create or replace function public.restore_student")
    );
    const restoreStudent = sql.slice(
      sql.indexOf("create or replace function public.restore_student"),
      sql.indexOf("create or replace function public.delete_student")
    );
    const deleteStudent = sql.slice(
      sql.indexOf("create or replace function public.delete_student"),
      sql.indexOf("create or replace function public.remove_student_access")
    );
    expect(hasAccess).toMatch(/a\.access_role = 'parent' and s\.is_active/i);
    expect(hasAccess).toMatch(/a\.access_role = 'teacher' and public\.is_approved_teacher\(auth\.uid\(\)\)/i);
    expect(canManage).toMatch(/public\.is_approved_teacher\(auth\.uid\(\)\)/i);
    expect(canManage).toMatch(/a\.access_role = 'teacher'/i);
    expect(canManage).not.toMatch(/s\.is_active/i);
    expect(createStudent).toMatch(/public\.is_approved_teacher\(auth\.uid\(\)\)/i);
    expect(archiveStudent).toMatch(/public\.can_manage_student\(p_student_id\)/i);
    expect(restoreStudent).toMatch(/public\.can_manage_student\(p_student_id\)/i);
    expect(deleteStudent).toMatch(/public\.can_manage_student\(s\.id\)/i);
    expect(deleteStudent).toMatch(/delete from public\.progress[\s\S]*delete from public\.student_reviews[\s\S]*delete from public\.students/i);
    expect(baseline).toMatch(/function public\.update_student[\s\S]*public\.can_manage_student\(p_student_id\)/i);
    expect(sql).toMatch(/grant execute on function public\.delete_student\(uuid\) to authenticated/i);
  });

  it("limits parent visibility to owned or explicitly assigned students", async () => {
    const baseSql = await readFile(migrationPath, "utf8");
    const sql = await readFile(roleMigrationPath, "utf8");
    expect(sql).toMatch(/function public\.has_student_access[\s\S]*public\.is_student_owner\(p_student_id\)[\s\S]*a\.adult_id = auth\.uid\(\)[\s\S]*a\.access_role = 'parent' and s\.is_active/i);
    expect(baseSql).toMatch(/create policy bloompath_students_select_accessible[\s\S]*public\.has_student_access\(id\)/i);
    expect(baseSql).toMatch(/create policy bloompath_progress_select_accessible[\s\S]*public\.can_view_student\(student_id\)/i);
  });

  it("limits parent reviews to reads and makes teacher review writes authorization-checked RPCs", async () => {
    const sql = await readFile(roleMigrationPath, "utf8");
    expect(sql).toMatch(/create policy bloompath_student_reviews_select_accessible[\s\S]*public\.can_view_student\(student_id\)/i);
    expect(sql).toMatch(/function public\.create_student_review[\s\S]*public\.is_approved_teacher\(auth\.uid\(\)\)[\s\S]*public\.can_manage_student\(p_student_id\)/i);
    expect(sql).toMatch(/function public\.update_student_review[\s\S]*public\.can_manage_student\(r\.student_id\)/i);
    expect(sql).toMatch(/function public\.delete_student_review[\s\S]*public\.can_manage_student\(r\.student_id\)/i);
    expect(sql).toMatch(/revoke all privileges on table public\.student_reviews from public, anon, authenticated[\s\S]*grant select on public\.student_reviews to authenticated/i);
  });

  it("restricts aggregate learning time to adults authorized for the Student", async () => {
    const sql = await readFile(roleMigrationPath, "utf8");
    const summary = sql.slice(
      sql.indexOf("create or replace function public.get_student_learning_time_summary"),
      sql.indexOf("create or replace function public.create_student")
    );
    expect(summary).toMatch(/auth\.uid\(\) is null or not public\.can_view_student\(p_student_id\)/i);
    expect(summary).toMatch(/from public\.learning_sessions ls[\s\S]*where ls\.student_id = p_student_id/i);
    expect(summary).toMatch(/'total_seconds'[\s\S]*'activities'/i);
    expect(sql).toMatch(/revoke all on function public\.get_student_learning_time_summary\(uuid\) from public, anon/i);
    expect(sql).toMatch(/grant execute on function public\.get_student_learning_time_summary\(uuid\) to authenticated/i);
  });

  it("enforces teacher-configured daily time limits for session and progress writes", async () => {
    const sql = await readFile(dailyTimeLimitPath, "utf8");
    const setterStart = sql.indexOf("create or replace function public.set_student_daily_time_limit");
    const budgetStart = sql.indexOf("create or replace function public.get_student_daily_time_budget");
    const setter = sql.slice(setterStart, budgetStart);
    const triggerStart = sql.indexOf("create or replace function public.bloompath_enforce_daily_time_limit");
    const triggerEnd = sql.indexOf("drop trigger if exists", triggerStart);
    const trigger = sql.slice(triggerStart, triggerEnd);

    expect(sql).toMatch(/add column if not exists daily_time_limit_minutes integer/i);
    expect(sql).toMatch(/daily_time_limit_minutes is null\s+or daily_time_limit_minutes between 5 and 240/i);
    expect(sql).toMatch(/range_agg\(tstzrange[\s\S]*last_seen_at \+ interval '2 minutes'/i);
    expect(setter).toMatch(/public\.can_manage_student\(p_student_id\)/i);
    expect(setter).toMatch(/daily_time_limit_minutes = p_limit_minutes/i);
    expect(trigger).toMatch(/pg_advisory_xact_lock[\s\S]*for update/i);
    expect(trigger).toMatch(/bloompath_student_daily_used_seconds\(new\.student_id\)[\s\S]*daily learning time limit has been reached/i);
    expect(trigger).toMatch(/tg_table_name = 'progress'[\s\S]*recorded learning session is required/i);
    expect(sql).toMatch(/before insert or update of last_seen_at on public\.learning_sessions/i);
    expect(sql).toMatch(/before insert or update on public\.progress/i);
    expect(sql).toMatch(/is_valid_practice_session\(p_student_id, p_practice_token\)/i);
    expect(sql).toMatch(/revoke all on function public\.set_student_daily_time_limit\(uuid, integer\) from public, anon/i);
    expect(sql).toMatch(/grant execute on function public\.set_student_daily_time_limit\(uuid, integer\) to authenticated/i);
    expect(sql).not.toMatch(/alter table public\.students grant update/i);
    const definerCount = (sql.match(/\bsecurity definer\b/gi) || []).length;
    const fixedPathCount = (sql.match(/\bsecurity definer\s+set search_path\s*=/gi) || []).length;
    expect(definerCount).toBeGreaterThan(0);
    expect(fixedPathCount).toBe(definerCount);
  });

  it("uses a fixed search_path for every role-migration SECURITY DEFINER function", async () => {
    const sql = await readFile(roleMigrationPath, "utf8");
    const definerCount = (sql.match(/\bsecurity definer\b/gi) || []).length;
    const fixedPathCount = (sql.match(/\bsecurity definer\s+set search_path\s*=/gi) || []).length;
    expect(definerCount).toBeGreaterThan(0);
    expect(fixedPathCount).toBe(definerCount);
  });

  it("scopes student-facing profile and progress access to an active practice capability", async () => {
    const sql = await readFile(roleMigrationPath, "utf8");
    const startPractice = sql.slice(
      sql.indexOf("create or replace function public.start_student_practice"),
      sql.indexOf("create or replace function public.get_student_practice_profile")
    );
    expect(sql).toMatch(/function public\.get_student_practice_profile[\s\S]*ps\.token_hash = p_practice_token_hash[\s\S]*ps\.ended_at is null[\s\S]*ps\.expires_at > now\(\)/i);
    expect(sql).toMatch(/function public\.get_student_practice_progress[\s\S]*ps\.token_hash = p_practice_token_hash[\s\S]*ps\.ended_at is null[\s\S]*ps\.expires_at > now\(\)/i);
    expect(sql).toMatch(/function public\.save_progress[\s\S]*s\.token_hash = p_practice_token_hash[\s\S]*s\.ended_at is null[\s\S]*s\.expires_at > now\(\)/i);
    expect(startPractice).toMatch(/auth\.uid\(\) is null or not public\.can_view_student\(p_student_id\)/i);
    expect(startPractice).toMatch(/pg_advisory_xact_lock[\s\S]*where launched_by = auth\.uid\(\) and ended_at is null/i);
  });

  it("allows session ending only with a valid token for an active, unexpired Student session", async () => {
    const sql = await readFile(sessionEndMigrationPath, "utf8");
    const functionSql = sql.slice(
      sql.indexOf("create or replace function public.end_student_learning_session"),
      sql.indexOf("revoke all on function public.end_student_learning_session")
    );
    const validationIndex = functionSql.indexOf("if p_practice_token_hash is null");
    const lookupIndex = functionSql.indexOf("from public.student_practice_sessions ps");
    const updateIndex = functionSql.indexOf("update public.learning_sessions ls");

    expect(validationIndex).toBeGreaterThanOrEqual(0);
    expect(functionSql).toMatch(/p_practice_token_hash !~ '\^\[0-9a-f\]\{64\}\$'/i);
    expect(validationIndex).toBeLessThan(lookupIndex);
    expect(functionSql).toMatch(/ps\.ended_at is null[\s\S]*ps\.expires_at > now\(\)[\s\S]*s\.is_active[\s\S]*for update of ps/i);
    expect(lookupIndex).toBeLessThan(updateIndex);
  });

  it("rejects ended, expired, and inactive practice sessions before updating learning time", async () => {
    const sql = await readFile(sessionEndMigrationPath, "utf8");
    const functionSql = sql.slice(
      sql.indexOf("create or replace function public.end_student_learning_session"),
      sql.indexOf("revoke all on function public.end_student_learning_session")
    );
    const lookup = functionSql.slice(
      functionSql.indexOf("from public.student_practice_sessions ps"),
      functionSql.indexOf("if not found then raise exception 'Active student practice session")
    );

    expect(lookup).toMatch(/ps\.ended_at is null/i);
    expect(lookup).toMatch(/ps\.expires_at > now\(\)/i);
    expect(lookup).toMatch(/s\.is_active/i);
  });

  it("preserves idempotent reads but never rewrites an already-ended learning session", async () => {
    const sql = await readFile(sessionEndMigrationPath, "utf8");
    const functionSql = sql.slice(
      sql.indexOf("create or replace function public.end_student_learning_session"),
      sql.indexOf("revoke all on function public.end_student_learning_session")
    );
    const update = functionSql.slice(
      functionSql.indexOf("update public.learning_sessions ls"),
      functionSql.indexOf("if found then return v_duration")
    );
    const repeatRead = functionSql.slice(
      functionSql.indexOf("select ls.duration_seconds into v_duration"),
      functionSql.indexOf("if not found then raise exception 'Student learning session")
    );

    expect(update).toMatch(/ls\.ended_at is null/i);
    expect(repeatRead).toMatch(/ls\.ended_at is not null/i);
    expect(repeatRead).not.toMatch(/\bupdate\b/i);
  });
});

describe("Phase 1 forward-only security, capacity & grading contract", () => {
  it("uses fixed search_path on every SECURITY DEFINER function in the Phase 1 migration", async () => {
    const sql = await readFile(phase1MigrationPath, "utf8");
    const definerCount = (sql.match(/\bsecurity definer\b/gi) || []).length;
    const fixedPathCount = (sql.match(/\bsecurity definer\s+set search_path\s*=/gi) || []).length;
    expect(definerCount).toBeGreaterThan(0);
    expect(fixedPathCount).toBe(definerCount);
  });

  describe("self-service classroom migration contract", () => {
    it("limits teacher enrollment to the current account and enforces six seats without dropping data", async () => {
      const sql = await readFile(selfServiceTeacherPath, "utf8");
      const createStudent = sql.slice(
        sql.indexOf("create or replace function public.create_student"),
        sql.indexOf("revoke all on function public.create_student")
      );
      const createStudentAtDesk = sql.slice(
        sql.indexOf("create or replace function public.create_student_at_desk"),
        sql.indexOf("revoke all on function public.create_student_at_desk")
      );
      const restoreStudent = sql.slice(
        sql.indexOf("create or replace function public.restore_student"),
        sql.indexOf("revoke all on function public.restore_student")
      );

      expect(sql).toMatch(/raw_user_meta_data ->> 'account_role' = 'teacher'/i);
      expect(createStudentAtDesk).toMatch(/public\.is_approved_teacher\(auth\.uid\(\)\)/i);
      expect(createStudentAtDesk).toMatch(/teacher_active_student_count\(auth\.uid\(\)\) >= 6/i);
      expect(createStudentAtDesk).toMatch(/desk_number = p_desk_number/i);
      expect(sql).toMatch(/students_owner_active_desk_unique_idx/i);
      expect(restoreStudent).toMatch(/teacher_active_student_count\(v_owner_id\) >= 6/i);
      expect(sql).not.toMatch(/\b(?:drop|truncate)\s+(?:table|public\.)/i);
      expect(sql).not.toMatch(/disable\s+row\s+level\s+security/i);
      expect(sql).toMatch(/notify\s+pgrst,\s*'reload schema'/i);
    });
  });

  it("persists Auth account roles and backfills existing teacher access without a client approval RPC", async () => {
    const sql = await readFile(accountRolePath, "utf8");
    expect(sql).toMatch(/alter table public\.profiles\s+add column if not exists account_role text/i);
    expect(sql).toMatch(/raw_user_meta_data ->> 'account_role'/i);
    expect(sql).toMatch(/insert into public\.teacher_applications[\s\S]*where p\.account_role = 'teacher'[\s\S]*on conflict \(user_id\) do update[\s\S]*status = 'approved'/i);
    expect(sql).toMatch(/insert into public\.profiles \(id, full_name, account_role\)/i);
    expect(sql).toMatch(/drop function if exists public\.enable_teacher_access\(\)/i);
    expect(sql).toMatch(/notify pgrst,\s*'reload schema'/i);
    expect(sql).not.toMatch(/disable\s+row\s+level\s+security/i);
  });

  it("repairs only the confirmed demo teacher and restores role-aware Auth provisioning", async () => {
    const sql = await readFile(demoTeacherRoleRepairPath, "utf8");
    const triggerFunctionStart = sql.indexOf("create or replace function public.bloompath_handle_new_auth_user");
    const triggerStart = sql.indexOf("create trigger bloompath_on_auth_user_created");
    const triggerFunction = sql.slice(triggerFunctionStart, sql.indexOf("\n$$;", triggerFunctionStart));

    expect(sql).toMatch(/to_regclass\('public\.teacher_applications'\) is null/i);
    expect(sql).toMatch(/auth\.users[\s\S]*ad08ac6c-275e-4f0b-85d5-9904fa126e8e[\s\S]*teacher\.demo@bloompath\.test[\s\S]*email_confirmed_at is not null/i);
    expect(sql).toMatch(/update public\.profiles p[\s\S]*set account_role = 'teacher'/i);
    expect(sql).toMatch(/insert into public\.teacher_applications[\s\S]*'approved'[\s\S]*on conflict \(user_id\) do update/i);
    expect(triggerFunction).toMatch(/security definer\s+set search_path = pg_catalog, public/i);
    expect(triggerFunction).toMatch(/raw_user_meta_data ->> 'account_role' = 'teacher'/i);
    expect(triggerStart).toBeGreaterThan(triggerFunctionStart);
    expect(sql).toMatch(/drop trigger if exists bloompath_on_auth_user_created on auth\.users/i);
    expect(sql).not.toMatch(/\b(?:drop|truncate)\s+(?:table|public\.)/i);
    expect(sql).not.toMatch(/disable\s+row\s+level\s+security/i);
  });

  it("revokes client save_progress, delete_student, review mutations, and old hash-token practice overloads", async () => {
    const sql = await readFile(phase1MigrationPath, "utf8");
    expect(sql).toMatch(/revoke all on function public\.save_progress\(uuid, text, text, integer, integer, integer, text\) from public, anon, authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.delete_student\(uuid\) from public, anon, authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.update_student_review\(uuid, text, text\) from public, anon, authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.delete_student_review\(uuid\) from public, anon, authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.start_student_practice\(uuid, text\) from public, anon, authenticated/i);
  });

  it("enforces review immutability and safe account-deletion cascades", async () => {
    const sql = await readFile(phase1MigrationPath, "utf8");
    expect(sql).toMatch(/alter table public\.student_reviews[\s\S]*alter column teacher_id drop not null/i);
    expect(sql).toMatch(/foreign key \(student_id\) references public\.students\(id\) on delete restrict/i);
    expect(sql).toMatch(/foreign key \(teacher_id\) references public\.profiles\(id\) on delete set null/i);
    expect(sql).toMatch(/foreign key \(student_id\) references public\.students\(id\) on delete restrict/i);
    expect(sql).toMatch(/create trigger bloompath_student_reviews_immutable[\s\S]*before update or delete on public\.student_reviews/i);
    expect(sql).toMatch(/tg_op = 'DELETE'[\s\S]*Teacher reviews are permanent and cannot be deleted/i);
    expect(sql).toMatch(/not exists \(select 1 from public\.profiles p where p\.id = old\.teacher_id\)/i);
  });

  it("enforces atomic 8-student teacher capacity and preserves parent links on ownership transfer", async () => {
    const sql = await readFile(phase1MigrationPath, "utf8");
    expect(sql).toMatch(/function public\.teacher_active_student_count/i);
    expect(sql).toMatch(/pg_advisory_xact_lock\([^;]*'teacher-capacity'\)/i);

    const createStart = sql.indexOf("create or replace function public.create_student");
    const restoreStart = sql.indexOf("create or replace function public.restore_student");
    const redeemStart = sql.indexOf("create or replace function public.redeem_invitation");
    const removeStart = sql.indexOf("create or replace function public.remove_student_access");
    const transferStart = sql.indexOf("create or replace function public.accept_ownership_transfer");
    const recoverStart = sql.indexOf("create or replace function public.admin_recover_student");

    const createFn = sql.slice(createStart, restoreStart);
    const restoreFn = sql.slice(restoreStart, redeemStart);
    const redeemFn = sql.slice(redeemStart, removeStart);
    const removeFn = sql.slice(removeStart, transferStart);
    const transferFn = sql.slice(transferStart, recoverStart);

    expect(createFn).toMatch(/teacher_active_student_count\(auth\.uid\(\)\) >= 8/i);
    expect(restoreFn).toMatch(/teacher_active_student_count\(v_owner_id\) >= 8/i);
    expect(redeemFn).toMatch(/teacher_active_student_count\(auth\.uid\(\)\) >= 8/i);
    expect(transferFn).toMatch(/teacher_active_student_count\(auth\.uid\(\)\) >= 8/i);
    expect(transferFn).toMatch(/delete from public\.student_access[\s\S]*access_role = 'teacher'/i);
    expect(transferFn).toMatch(/update public\.student_practice_sessions[\s\S]*revoked_reason[\s\S]*'ownership_transfer'/i);
    expect(removeFn).toMatch(/update public\.student_practice_sessions[\s\S]*'access_removed'[\s\S]*launched_by = p_adult_id/i);
  });

  it("stores secret objects with bcrypt, isolates private tables, and hashes raw practice tokens server-side", async () => {
    const sql = await readFile(phase1MigrationPath, "utf8");
    expect(sql).toMatch(/extensions\.crypt\(\s*'bloompath-secret:'[\s\S]*extensions\.gen_salt\('bf', 10\)/i);
    expect(sql).toMatch(/extensions\.gen_random_bytes\(32\)/i);
    expect(sql).toMatch(/extensions\.gen_random_bytes\(10\)/i);
    expect(sql).toMatch(/public\.hash_practice_token/i);
    expect(sql).toMatch(/has_table_privilege\('authenticated', v_rel, 'SELECT'\)/i);
    expect(sql).toMatch(/classroom_code_rotated/i);
    // Secret verification only replaces existing active sessions after bcrypt check passes.
    const loginFn = sql.slice(
      sql.indexOf("create or replace function public.login_student_with_secret"),
      sql.indexOf("create or replace function public.get_activity_questions")
    );
    const cryptPos = loginFn.indexOf("extensions.crypt(");
    const replaceSessionPos = loginFn.indexOf("revoked_reason = coalesce(revoked_reason, 'replaced_by_new_session')");
    expect(cryptPos).toBeGreaterThan(-1);
    expect(replaceSessionPos).toBeGreaterThan(cryptPos);
  });

  it("seeds the exact 13-activity catalog with typing-garden at sequence_order 4", async () => {
    const sql = await readFile(phase1MigrationPath, "utf8");
    const expectedEntries = [
      ["find-the-letter", "academics", 1],
      ["count-the-objects", "academics", 2],
      ["counting-coins", "academics", 3],
      ["typing-garden", "academics", 4],
      ["match-the-shape", "recognition", 5],
      ["match-the-colour", "recognition", 6],
      ["matching-pairs", "memory", 7],
      ["what-comes-next", "memory", 8],
      ["remember-the-sequence", "memory", 9],
      ["how-do-i-feel", "communication", 10],
      ["what-do-i-need", "communication", 11],
      ["morning-routine", "living", 12],
      ["what-should-i-wear", "living", 13],
    ];
    for (const [id, category, order] of expectedEntries) {
      expect(sql).toMatch(new RegExp(`'${id}'\\s*,\\s*'${category}'\\s*,\\s*${order}\\b`));
    }
  });
});

describe("practice-session access hardening contract", () => {
  it("blocks unapproved teacher applicants and requires approved owner or assigned adult access", async () => {
    const sql = await readFile(practiceSessionHardeningPath, "utf8");
    const functionStart = sql.indexOf("create or replace function public.is_valid_practice_session");
    const functionEnd = sql.indexOf("\n$$;", functionStart);
    const definition = sql.slice(functionStart, functionEnd);

    expect(definition).toMatch(/returns boolean[\s\S]*security definer\s+set search_path = pg_catalog, public, auth/i);
    expect(definition).toMatch(/ta\.user_id = v_session\.launched_by[\s\S]*ta\.status in \('pending', 'rejected'\)/i);
    expect(definition).toMatch(/v_student\.owner_id = v_session\.launched_by\s+and public\.is_approved_teacher\(v_session\.launched_by\)/i);
    expect(definition).toMatch(/a\.access_role = 'parent'/i);
    expect(definition).toMatch(/a\.access_role = 'teacher'[\s\S]*public\.is_approved_teacher\(v_session\.launched_by\)/i);
    expect(definition).toMatch(/classroom_code_version = v_session\.classroom_code_version/i);
    expect(sql).toMatch(/revoke all on function public\.is_valid_practice_session\(uuid, text\)\s+from public, anon, authenticated/i);
  });
});

describe("invitation and ownership serialization contract", () => {
  it("checks invitation authority before locking and redeems in student-then-invitation order", async () => {
    const sql = await readFile(invitationSerializationPath, "utf8");
    const createStart = sql.indexOf("create or replace function public.create_invitation");
    const redeemStart = sql.indexOf("create or replace function public.redeem_invitation");
    const createFn = sql.slice(createStart, redeemStart);
    const redeemFn = sql.slice(redeemStart);
    const authorizationCheck = createFn.indexOf("public.can_manage_student(p_student_id)");
    const studentLock = createFn.indexOf("for update");
    const redeemStudentLock = redeemFn.indexOf("from public.students s");
    const redeemStudentForUpdate = redeemFn.indexOf("for update", redeemStudentLock);
    const redeemInvitationLock = redeemFn.indexOf("from public.invite_codes i", redeemStudentForUpdate);
    const redeemInvitationForUpdate = redeemFn.indexOf("for update", redeemInvitationLock);
    const capacityLock = redeemFn.indexOf("pg_advisory_xact_lock");
    const expiryRecheck = redeemFn.indexOf("v_invite.expires_at <= clock_timestamp()", capacityLock);

    expect(authorizationCheck).toBeGreaterThanOrEqual(0);
    expect(studentLock).toBeGreaterThan(authorizationCheck);
    expect(redeemStudentForUpdate).toBeGreaterThan(redeemStudentLock);
    expect(redeemInvitationForUpdate).toBeGreaterThan(redeemInvitationLock);
    expect(redeemInvitationLock).toBeGreaterThan(redeemStudentForUpdate);
    expect(expiryRecheck).toBeGreaterThan(capacityLock);
    expect(redeemFn).toMatch(/email_confirmed_at is null/i);
    expect(redeemFn).toMatch(/v_email <> lower\(v_invite\.recipient_email\)/i);
    expect(redeemFn).toMatch(/ta\.status in \('pending', 'rejected'\)/i);
    expect(sql).toMatch(/revoke all on function public\.redeem_invitation\(text\)[\s\S]*to authenticated/i);
  });
});

describe("teacher ownership and atomic classroom creation contract", () => {
  it("limits teacher access to owned students while preserving linked parent reads", async () => {
    const sql = await readFile(teacherHardeningPath, "utf8");
    const accessStart = sql.indexOf("create or replace function public.has_student_access");
    const manageStart = sql.indexOf("create or replace function public.can_manage_student");
    const countStart = sql.indexOf("create or replace function public.teacher_active_student_count");
    const policyStart = sql.indexOf("create policy bloompath_student_access_select_related");
    const practiceStart = sql.indexOf("create or replace function public.is_valid_practice_session");
    const rosterStart = sql.indexOf("create or replace function public.lookup_classroom_roster");
    const loginStart = sql.indexOf("create or replace function public.login_student_with_secret");
    const atomicStart = sql.indexOf("create or replace function public.create_student_at_desk");
    const access = sql.slice(accessStart, manageStart);
    const manage = sql.slice(manageStart, countStart);
    const count = sql.slice(countStart, policyStart);
    const policy = sql.slice(policyStart, practiceStart);
    const practice = sql.slice(practiceStart, rosterStart);
    const roster = sql.slice(rosterStart, loginStart);
    const login = sql.slice(loginStart, atomicStart);

    expect(access).toMatch(/public\.is_student_owner\(p_student_id\)[\s\S]*public\.is_approved_teacher\(auth\.uid\(\)\)/i);
    expect(access).toMatch(/a\.access_role = 'parent'/i);
    expect(access).not.toMatch(/s\.is_active/i);
    expect(access).not.toMatch(/access_role = 'teacher'/i);
    expect(manage).toMatch(/public\.is_approved_teacher\(auth\.uid\(\)\)[\s\S]*public\.is_student_owner\(p_student_id\)/i);
    expect(manage).not.toMatch(/student_access/i);
    expect(count).toMatch(/where s\.owner_id = p_teacher_id\s+and s\.is_active/i);
    expect(sql).toMatch(/create trigger bloompath_students_active_capacity[\s\S]*before insert or update of owner_id, is_active on public\.students/i);
    expect(sql).toMatch(/bloompath_enforce_active_student_capacity[\s\S]*teacher-capacity[\s\S]*v_active_count >= 6/i);
    expect(policy).toMatch(/ta\.status in \('pending', 'rejected'\)/i);
    expect(policy).toMatch(/access_role = 'parent'/i);
    expect(policy).toMatch(/public\.is_student_owner\(student_id\)[\s\S]*public\.is_approved_teacher\(auth\.uid\(\)\)/i);
    expect(practice).toMatch(/v_student\.owner_id = v_session\.launched_by/i);
    expect(practice).toMatch(/a\.access_role = 'parent'/i);
    expect(practice).not.toMatch(/access_role = 'teacher'/i);
    expect(roster).toMatch(/s\.owner_id = v_teacher_id/i);
    expect(roster).not.toMatch(/access_role = 'teacher'/i);
    expect(login).toMatch(/s\.owner_id = v_classroom\.teacher_id/i);
    expect(login).not.toMatch(/access_role = 'teacher'/i);
    expect(sql).not.toMatch(/\bdrop\s+(?:table|function)\b/i);
  });

  describe("secure teacher-created parent accounts", () => {
    it("limits the parent-link RPC to the service role and checks ownership in the transaction", async () => {
      const sql = await readFile(parentLinkPath, "utf8");

      expect(sql).toMatch(/security definer\s+set search_path\s*=/i);
      expect(sql).toMatch(/public\.is_approved_teacher\(p_teacher_id\)/i);
      expect(sql).toMatch(/from public\.students s[\s\S]*where s\.id = p_student_id\s+for update/i);
      expect(sql).toMatch(/v_owner_id <> p_teacher_id or not v_is_active/i);
      expect(sql).toMatch(/p\.account_role = 'parent'/i);
      expect(sql).toMatch(/insert into public\.student_access \(adult_id, student_id, access_role\)[\s\S]*'parent'/i);
      expect(sql).toMatch(/revoke all on function public\.create_parent_student_link\(uuid, uuid, uuid\)[\s\S]*from public, anon, authenticated/i);
      expect(sql).toMatch(/grant execute on function public\.create_parent_student_link\(uuid, uuid, uuid\)\s+to service_role/i);
      expect(sql).not.toMatch(/\bdrop\s+(?:table|function)\b/i);
    });

    it("verifies the teacher and student before creating a confirmed parent through server credentials", async () => {
      const source = await readFile(parentAccountFunctionPath, "utf8");

      expect(source).toMatch(/userClient\.auth\.getUser\(\)/);
      expect(source).toMatch(/profile\?\.account_role !== "teacher"/);
      expect(source).toMatch(/rpc\("is_approved_teacher"/);
      expect(source).toMatch(/student\.owner_id !== userData\.user\.id \|\| !student\.is_active/);
      expect(source).toMatch(/Deno\.env\.get\("SUPABASE_SERVICE_ROLE_KEY"\)/);
      expect(source).toMatch(/admin\.createUser\(\{[\s\S]*email_confirm: true[\s\S]*account_role: "parent"/);
      expect(source).toMatch(/rpc\("create_parent_student_link"/);
      expect(source).toMatch(/auth\.admin\.deleteUser\(created\.user\.id\)/);
      expect(source).not.toMatch(/password\s*:\s*created\.user|parent:\s*\{[^}]*password/i);
    });
  });

  it("allocates a free desk whenever an active student's owner changes", async () => {
    const sql = await readFile(teacherHardeningPath, "utf8");
    const triggerStart = sql.indexOf("create or replace function public.bloompath_enforce_active_student_capacity");
    const triggerEnd = sql.indexOf("\n$$;", triggerStart);
    const trigger = sql.slice(triggerStart, triggerEnd);

    expect(trigger).toMatch(/tg_op = 'UPDATE' and new\.owner_id is distinct from old\.owner_id/i);
    expect(trigger).toMatch(/generate_series\(1, 6\)[\s\S]*not exists[\s\S]*s\.owner_id = new\.owner_id[\s\S]*s\.desk_number = available_desk\.desk_number/i);
    expect(trigger).toMatch(/new\.desk_number := v_desk_number/i);
    expect(trigger).toMatch(/No classroom desk is available for this student transfer/i);
  });

  it("preserves linked parents' archived history as read-only data", async () => {
    const sql = await readFile(teacherHardeningPath, "utf8");
    const priorSql = await readFile("supabase/migrations/20261129000000_phase1_access_gate_hardening.sql", "utf8");
    const reviewSql = await readFile(roleMigrationPath, "utf8");
    const phase1Sql = await readFile(phase1MigrationPath, "utf8");
    const dashboard = await readFile("js/dashboard-page.js", "utf8");
    const accessStart = sql.indexOf("create or replace function public.has_student_access");
    const manageStart = sql.indexOf("create or replace function public.can_manage_student");
    const access = sql.slice(accessStart, manageStart);
    const policyStart = sql.indexOf("create policy bloompath_student_access_select_related");
    const practiceStart = sql.indexOf("create or replace function public.is_valid_practice_session");
    const policy = sql.slice(policyStart, practiceStart);

    expect(priorSql).toMatch(/a\.access_role = 'parent' and s\.is_active/i);
    expect(access).toMatch(/a\.access_role = 'parent'/i);
    expect(access).not.toMatch(/s\.is_active/i);
    expect(policy).toMatch(/adult_id = auth\.uid\(\)\s+and access_role = 'parent'/i);
    expect(policy).not.toMatch(/s\.is_active/i);
    expect(reviewSql).toMatch(/create policy bloompath_student_reviews_select_accessible[\s\S]*public\.can_view_student\(student_id\)/i);
    expect(phase1Sql).toMatch(/revoke all on function public\.update_student_review\(uuid, text, text\) from public, anon, authenticated/i);
    expect(phase1Sql).toMatch(/revoke all on function public\.delete_student_review\(uuid\) from public, anon, authenticated/i);
    expect(phase1Sql).toMatch(/create trigger bloompath_student_reviews_immutable[\s\S]*before update or delete on public\.student_reviews/i);
    expect(dashboard).toMatch(/for \(const student of students\) \{/);
    expect(dashboard).toMatch(/Archived learner/);
    expect(dashboard).toMatch(/Historical progress, reviews, and messages are read-only/);
    expect(dashboard).toMatch(/student\.is_active[\s\S]*listStudentMessages\(student\.id\)/i);
  });

  it("creates student credentials, difficulty, and desk assignment in one six-seat RPC", async () => {
    const sql = await readFile(teacherHardeningPath, "utf8");
    const createStart = sql.indexOf("create or replace function public.create_student_at_desk");
    const wrapperStart = sql.indexOf(
      "create or replace function public.create_student_at_desk",
      createStart + 1
    );
    const createFn = sql.slice(createStart, wrapperStart);

    expect(createFn).toMatch(/auth\.uid\(\) is null or not public\.is_approved_teacher\(auth\.uid\(\)\)/i);
    expect(createFn).toMatch(/pg_advisory_xact_lock[\s\S]*teacher_active_student_count\(auth\.uid\(\)\) >= 6/i);
    expect(createFn).toMatch(/insert into public\.students[\s\S]*difficulty/i);
    expect(createFn).toMatch(/extensions\.crypt[\s\S]*extensions\.gen_salt\('bf', 10\)/i);
    expect(createFn).toMatch(/insert into public\.student_credentials/i);
    expect(sql).toMatch(/revoke all on function public\.create_student_at_desk\(text, text, smallint, text, text\)[\s\S]*to authenticated/i);
    expect(sql).toMatch(/grant execute on function public\.create_student_at_desk\(text, text, smallint, text, text\) to authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.create_student_at_desk\(text, text, smallint\) from public, anon, authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.create_student\(text, text\) from public, anon, authenticated/i);
  });

  it("removes invitation-code screens from the current frontend without deleting database records", async () => {
    const dashboard = await readFile("pages/dashboard.html", "utf8");
    const dashboardLogic = await readFile("js/dashboard-page.js", "utf8");
    const transfers = await readFile("js/ownership-transfers.js", "utf8");

    expect(dashboard).not.toMatch(/invitation-code|redeem-form|redeem-panel/i);
    expect(dashboardLogic).not.toMatch(/create_invitation|redeem_invitation|revoke_invitation/i);
    expect(dashboardLogic).toMatch(/requestOwnershipTransfer/);
    expect(transfers).toMatch(/request_ownership_transfer/);
  });
});
