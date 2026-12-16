import { isSupabaseConfigured, requireSupabase } from "./supabase.js";
import {
  clearActiveProfileSession,
  hasActiveProfileSession,
} from "./profiles.js";

const ACTIVE_STUDENT_KEY = "bloompath.cloudStudent";
const ACTIVE_STUDENT_NAME_KEY = "bloompath.cloudStudentName";
const ACTIVE_STUDENT_AVATAR_KEY = "bloompath.cloudStudentAvatar";
const PRACTICE_TOKEN_KEY = "bloompath.practiceToken";
const LEGACY_PRACTICE_TOKEN_HASH_KEY = "bloompath.practiceTokenHash";
const STUDENT_LOGOUT_SIGNAL_KEY = "bloompath.studentLogoutSignal";

function requireText(value, label, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new Error(`${label} must be between 1 and ${maxLength} characters.`);
  }
  return value.trim();
}

async function rpc(name, args) {
  const { data, error } = await requireSupabase().rpc(name, args);
  if (error) throw error;
  return data;
}

export async function listAccessibleStudents() {
  const { data, error } = await requireSupabase()
    .from("students")
    .select("id, name, avatar, difficulty, owner_id, is_active, desk_number, daily_time_limit_minutes, created_at")
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

export async function createStudent({ name, avatar, deskNumber, difficulty }) {
  const studentName = requireText(name, "Student name", 100);
  const studentAvatar = requireText(avatar || "🌱", "Student avatar", 80);
  if (!Number.isInteger(deskNumber) || deskNumber < 1 || deskNumber > 6) {
    throw new Error("Choose one of the six classroom desks.");
  }
  // The database still stores a legacy credential for existing migration
  // compatibility. Learner sign-in no longer uses or exposes it.
  const studentSecretObject = "apple";
  if (!["easy", "medium", "hard"].includes(difficulty)) {
    throw new Error("Difficulty must be easy, medium, or hard.");
  }
  return rpc("create_student_at_desk", {
    p_name: studentName,
    p_avatar: studentAvatar,
    p_desk_number: deskNumber,
    p_secret_object: studentSecretObject,
    p_difficulty: difficulty,
  });
}

export async function createParentAccount({ studentId, email, password }) {
  if (typeof studentId !== "string" || !/^[0-9a-f-]{36}$/i.test(studentId)) {
    throw new Error("Choose a valid student.");
  }
  const rawIdentifier = typeof email === "string" ? email.trim().toLowerCase() : "";
  const parentEmail = rawIdentifier && !rawIdentifier.includes("@") && /^[a-z0-9._-]+$/i.test(rawIdentifier)
    ? `${rawIdentifier}@bloompath.test`
    : rawIdentifier;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parentEmail)) {
    throw new Error("Enter a valid parent username or email address.");
  }
  if (typeof password !== "string" || password.length < 10 || password.length > 128) {
    throw new Error("Use a password between 10 and 128 characters.");
  }

  const { data, error } = await requireSupabase().functions.invoke("create-parent-account", {
    body: { studentId, email: parentEmail, password },
  });
  if (error) {
    let serverMessage = "";
    try {
      const ctx = error?.context;
      if (ctx && typeof ctx.json === "function") {
        const parsed = await ctx.json();
        if (typeof parsed?.error === "string") serverMessage = parsed.error;
      }
    } catch {
      // Fall back to the invoke error message when body is unavailable.
    }
    if (serverMessage) throw new Error(serverMessage);
    throw error;
  }
  if (!data?.parent?.id || data.parent.email !== parentEmail) {
    throw new Error("The parent account response was incomplete. Refresh and check linked accounts.");
  }
  return data.parent;
}

export async function updateStudent({ studentId, name, avatar }) {
  return rpc("update_student", {
    p_student_id: studentId,
    p_name: requireText(name, "Student name", 100),
    p_avatar: requireText(avatar || "🌱", "Student avatar", 80),
  });
}

export async function setStudentDifficulty({ studentId, difficulty }) {
  if (!["easy", "medium", "hard"].includes(difficulty)) {
    throw new Error("Difficulty must be easy, medium, or hard.");
  }
  return rpc("set_student_difficulty", {
    p_student_id: studentId,
    p_difficulty: difficulty,
  });
}

export async function setStudentDailyTimeLimit({ studentId, minutes }) {
  if (
    minutes !== null &&
    (!Number.isInteger(minutes) || minutes < 5 || minutes > 240)
  ) {
    throw new Error("Choose no limit or a daily limit between 5 and 240 minutes.");
  }
  return rpc("set_student_daily_time_limit", {
    p_student_id: studentId,
    p_limit_minutes: minutes,
  });
}

export async function getStudentDailyTimeBudget(studentId) {
  const practiceToken = getPracticeToken();
  const budget = await rpc("get_student_daily_time_budget", {
    p_student_id: studentId,
    p_practice_token: practiceToken,
  });
  const limitMinutes = budget?.daily_limit_minutes === null
    ? null
    : Number(budget?.daily_limit_minutes);
  const usedSeconds = Number(budget?.used_seconds);
  const remainingSeconds = budget?.remaining_seconds === null
    ? null
    : Number(budget?.remaining_seconds);
  if (
    (limitMinutes !== null && (!Number.isSafeInteger(limitMinutes) || limitMinutes < 5 || limitMinutes > 240)) ||
    !Number.isSafeInteger(usedSeconds) ||
    usedSeconds < 0 ||
    (remainingSeconds !== null && (!Number.isSafeInteger(remainingSeconds) || remainingSeconds < 0)) ||
    (limitMinutes === null) !== (remainingSeconds === null) ||
    typeof budget?.resets_at !== "string" ||
    !Number.isFinite(Date.parse(budget.resets_at))
  ) {
    throw new Error("The Student's daily learning-time budget is invalid.");
  }
  return {
    limitMinutes,
    usedSeconds,
    remainingSeconds,
    resetsAt: budget.resets_at,
  };
}

export async function archiveStudent(studentId) {
  return rpc("archive_student", { p_student_id: studentId });
}

export async function restoreStudent(studentId) {
  return rpc("restore_student", { p_student_id: studentId });
}

export async function removeStudentAccess(studentId, adultId) {
  return rpc("remove_student_access", {
    p_student_id: studentId,
    p_adult_id: adultId,
  });
}

export async function listStudentAccess(studentId) {
  const { data, error } = await requireSupabase()
    .from("student_access")
    .select("adult_id, access_role, created_at")
    .eq("student_id", studentId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

export async function listStudentProgress(studentId) {
  const { data, error } = await requireSupabase()
    .from("progress")
    .select("id, activity_id, category, score, total, attempts, turns, difficulty, correct_answers, incorrect_answers, is_first_completion, completed_at")
    .eq("student_id", studentId)
    .order("completed_at", { ascending: false });
  if (error) throw error;
  return data;
}

export async function listStudentQuestionAttempts(studentId) {
  const { data, error } = await requireSupabase()
    .from("activity_question_attempts")
    .select("id, progress_id, activity_id, question_index, is_correct, attempt_number, created_at")
    .eq("student_id", studentId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return data || [];
}

export async function listLearningSessions(studentId) {
  const { data, error } = await requireSupabase()
    .from("learning_sessions")
    .select("id, activity_id, started_at, ended_at, duration_seconds, last_seen_at")
    .eq("student_id", studentId)
    .order("started_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return data;
}

export async function getStudentLearningTimeSummary(studentId) {
  const summary = await rpc("get_student_learning_time_summary", {
    p_student_id: studentId,
  });
  if (!summary || typeof summary !== "object" || Array.isArray(summary) ||
      !Array.isArray(summary.activities)) {
    throw new Error("The Student learning-time summary could not be read.");
  }

  const totalSeconds = Number(summary.total_seconds);
  if (!Number.isSafeInteger(totalSeconds) || totalSeconds < 0) {
    throw new Error("The Student learning-time total is invalid.");
  }
  const activities = summary.activities.map((activity) => {
    const durationSeconds = Number(activity?.duration_seconds);
    if (
      (activity?.activity_id !== null && typeof activity?.activity_id !== "string") ||
      !Number.isSafeInteger(durationSeconds) ||
      durationSeconds < 0
    ) {
      throw new Error("A Student activity-time record is invalid.");
    }
    return {
      activityId: activity.activity_id,
      durationSeconds,
    };
  });
  return { totalSeconds, activities };
}

export async function applyForTeacher() {
  return rpc("apply_for_teacher");
}

export async function getTeacherApplicationStatus() {
  const supabase = requireSupabase();
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  const userId = sessionData.session?.user?.id;
  if (!userId) throw new Error("Sign in to verify your teacher access.");

  const { data, error } = await supabase
    .from("teacher_applications")
    .select("status, submitted_at, decision_note")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data ? [data] : [];
}

export async function getPendingTeacherApplications() {
  return rpc("list_teacher_applications");
}

export async function reviewTeacherApplication(userId, decision) {
  return rpc("review_teacher_application", {
    p_user_id: userId,
    p_decision: decision,
    p_decision_note: null,
  });
}

export async function recoverStudentOwnership({ studentId, newOwnerId, reason }) {
  return rpc("admin_recover_student", {
    p_student_id: studentId,
    p_new_owner_id: newOwnerId,
    p_reason: requireText(reason, "Recovery reason", 500),
  });
}

export function selectStudent(studentId) {
  if (typeof studentId !== "string" || !/^[0-9a-f-]{36}$/i.test(studentId)) {
    throw new Error("Choose a valid student profile.");
  }
  if (hasActiveProfileSession()) {
    throw new Error("Log out of the current learner before selecting another student.");
  }
  const activeStudentId = getActiveStudentId();
  if (activeStudentId && activeStudentId !== studentId) {
    throw new Error("Log out of the current learner before selecting another student.");
  }
  try {
    sessionStorage.setItem(ACTIVE_STUDENT_KEY, studentId);
  } catch {
    throw new Error("This browser could not save the selected student for this session.");
  }
}

function storePracticeSession({ studentId, name, avatar, practiceToken }) {
  if (typeof practiceToken !== "string" || !/^[0-9a-f]{64}$/i.test(practiceToken)) {
    throw new Error("Could not start a valid student practice session.");
  }
  try {
    selectStudent(studentId);
    sessionStorage.setItem(PRACTICE_TOKEN_KEY, practiceToken);
    sessionStorage.removeItem(LEGACY_PRACTICE_TOKEN_HASH_KEY);
    if (typeof name === "string") sessionStorage.setItem(ACTIVE_STUDENT_NAME_KEY, name);
    if (typeof avatar === "string") sessionStorage.setItem(ACTIVE_STUDENT_AVATAR_KEY, avatar);
  } catch (error) {
    console.error("Could not store student practice session.", error);
    clearActiveStudent();
    throw new Error("This browser could not save the practice session.");
  }
}

export async function listPublicStudentRoster() {
  const data = await rpc("list_student_entry_roster");
  return Array.isArray(data) ? data : [];
}

export async function beginStudentPracticeByStudentAndAvatar(studentId, avatarId) {
  if (typeof studentId !== "string" || !/^[0-9a-f-]{36}$/i.test(studentId)) {
    throw new Error("Choose a valid learner name first.");
  }
  const cleanAvatar = requireText(avatarId || "sunny-owl", "Character", 80);
  if (hasActiveProfileSession()) {
    throw new Error("Log out of the current learner before starting a cloud student session.");
  }
  if (getActiveStudentId()) {
    clearActiveStudent({ announce: false });
  }

  try {
    const data = await rpc("start_student_practice_for_student", {
      p_student_id: studentId,
      p_avatar: cleanAvatar,
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.student_id || !row?.practice_token) {
      console.error("start_student_practice_for_student returned incomplete data.", {
        studentId,
        cleanAvatar,
        data,
      });
      throw new Error("Could not start a valid student practice session.");
    }
    storePracticeSession({
      studentId: row.student_id,
      name: row.name || "Learner",
      avatar: cleanAvatar,
      practiceToken: row.practice_token,
    });
    return row;
  } catch (error) {
    console.error("beginStudentPracticeByStudentAndAvatar failed:", error?.message || error, error);
    clearActiveStudent();
    throw error;
  }
}

export async function beginStudentPracticeByCharacter(avatarId) {
  const cleanAvatar = requireText(avatarId || "sunny-owl", "Character", 80);
  if (hasActiveProfileSession()) {
    throw new Error("Log out of the current learner before starting a cloud student session.");
  }
  if (getActiveStudentId()) {
    clearActiveStudent({ announce: false });
  }

  try {
    const data = await rpc("start_student_practice_by_avatar", {
      p_avatar: cleanAvatar,
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.student_id || !row?.practice_token) {
      console.error("start_student_practice_by_avatar returned incomplete data.", { cleanAvatar, data });
      throw new Error("Could not start a valid student practice session.");
    }
    storePracticeSession({
      studentId: row.student_id,
      name: row.name || "Learner",
      avatar: cleanAvatar,
      practiceToken: row.practice_token,
    });
    return row;
  } catch (error) {
    console.error("beginStudentPracticeByCharacter failed:", error?.message || error, {
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
      error,
    });
    clearActiveStudent();
    throw error;
  }
}

export async function beginStudentPractice(student) {
  const studentId = typeof student === "string" ? student : student?.id;
  if (hasActiveProfileSession()) {
    throw new Error("Log out of the current learner before starting a cloud student session.");
  }
  if (getActiveStudentId() && getActiveStudentId() !== studentId) {
    throw new Error("Log out of the current learner before selecting another student.");
  }
  if (typeof studentId !== "string" || !/^[0-9a-f-]{36}$/i.test(studentId)) {
    throw new Error("Choose a valid student profile.");
  }

  try {
    const supabase = requireSupabase();
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData?.session?.user?.id) {
      throw new Error("A signed-in teacher session is required to start student practice.");
    }

    const data = await rpc("start_student_practice", { p_student_id: studentId });
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.practice_token) {
      console.error("start_student_practice returned no practice_token.", { studentId, data });
    }
    storePracticeSession({
      studentId,
      name: typeof student === "object" && student ? student.name || "" : "",
      avatar: typeof student === "object" && student ? student.avatar || "" : "",
      practiceToken: row?.practice_token,
    });
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) throw error;
    return row;
  } catch (error) {
    console.error("beginStudentPractice failed:", error?.message || error, {
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
      error,
    });
    clearActiveStudent();
    throw error;
  }
}

export async function getActiveStudentPracticeProfile() {
  const studentId = getActiveStudentId();
  const practiceToken = getPracticeToken();
  if (!studentId || !practiceToken) return null;

  const { data, error } = await requireSupabase().rpc("get_student_practice_profile", {
    p_student_id: studentId,
    p_practice_token: practiceToken,
  });
  if (error) throw error;
  const student = Array.isArray(data) ? data[0] : data;
  return student ? { ...student, isCloud: true } : null;
}

export async function getActiveStudentPracticeProgress() {
  const studentId = getActiveStudentId();
  const practiceToken = getPracticeToken();
  if (!studentId || !practiceToken) throw new Error("Log in again to select a learner.");

  const { data, error } = await requireSupabase().rpc("get_student_practice_progress", {
    p_student_id: studentId,
    p_practice_token: practiceToken,
  });
  if (error) throw error;
  return data || [];
}

export async function endStudentPractice() {
  const studentId = getActiveStudentId();
  const practiceToken = getPracticeToken();
  let endError;
  try {
    if (studentId && practiceToken) {
      await rpc("end_student_practice", {
        p_student_id: studentId,
        p_practice_token: practiceToken,
      });
    }
  } catch (error) {
    endError = error;
  }
  try {
    if (isSupabaseConfigured()) {
      const { data, error: sessionError } = await requireSupabase().auth.getSession();
      if (sessionError) throw sessionError;
      if (data.session) {
        const { error } = await requireSupabase().auth.signOut({ scope: "local" });
        if (error) throw error;
      }
    }
  } catch (error) {
    if (!endError) endError = error;
  } finally {
    if (!clearActiveStudent() && !endError) {
      endError = new Error("The browser could not clear the active student session.");
    }
  }
  if (endError) throw endError;
}

export function getActiveStudentId() {
  try {
    return sessionStorage.getItem(ACTIVE_STUDENT_KEY);
  } catch {
    return null;
  }
}

export function getActiveCloudStudent() {
  const id = getActiveStudentId();
  if (!id) return null;
  try {
    return {
      id,
      name: sessionStorage.getItem(ACTIVE_STUDENT_NAME_KEY) || "Student",
      avatar: sessionStorage.getItem(ACTIVE_STUDENT_AVATAR_KEY) || "🌱",
      isCloud: true,
    };
  } catch {
    return { id, name: "Student", avatar: "🌱", isCloud: true };
  }
}

export function getPracticeToken() {
  try {
    if (sessionStorage.getItem(LEGACY_PRACTICE_TOKEN_HASH_KEY)) {
      sessionStorage.removeItem(LEGACY_PRACTICE_TOKEN_HASH_KEY);
    }
    return sessionStorage.getItem(PRACTICE_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function onStudentLogout(callback) {
  const listener = (event) => {
    if (event.key === STUDENT_LOGOUT_SIGNAL_KEY && event.newValue) callback();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

export function clearActiveStudent({ announce = true } = {}) {
  let cleared = true;
  for (const key of [
    ACTIVE_STUDENT_KEY,
    ACTIVE_STUDENT_NAME_KEY,
    ACTIVE_STUDENT_AVATAR_KEY,
    PRACTICE_TOKEN_KEY,
    LEGACY_PRACTICE_TOKEN_HASH_KEY,
  ]) {
    try {
      sessionStorage.removeItem(key);
    } catch (error) {
      cleared = false;
      console.error(`Could not clear student session value ${key}.`, error);
    }
  }
  if (!clearActiveProfileSession()) {
    cleared = false;
    console.error("Could not clear the active local student profile.");
  }
  if (announce) {
    try {
      localStorage.setItem(STUDENT_LOGOUT_SIGNAL_KEY, `${Date.now()}-${Math.random()}`);
    } catch (error) {
      cleared = false;
      console.error("Could not notify other tabs that the student session ended.", error);
    }
  }
  return cleared;
}
