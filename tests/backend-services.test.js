import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSupabase: vi.fn(),
  isSupabaseConfigured: vi.fn(() => true),
  supabase: {
    auth: {
      signUp: vi.fn(),
      signInWithPassword: vi.fn(),
      signOut: vi.fn(),
      getSession: vi.fn(),
      updateUser: vi.fn(),
    },
    rpc: vi.fn(),
    from: vi.fn(),
    functions: { invoke: vi.fn() },
  },
}));

vi.mock("../js/supabase.js", () => ({
  requireSupabase: mocks.requireSupabase,
  isSupabaseConfigured: mocks.isSupabaseConfigured,
}));

import {
  deleteAdultAccount,
  getMyProfile,
  registerAdult,
  signIn,
  signOut,
  updateMyProfile,
} from "../js/auth.js";
import { requestOwnershipTransfer, acceptOwnershipTransfer } from "../js/ownership-transfers.js";
import { getActiveProgressStats, saveResult, submitActivityAttempt } from "../js/progress.js";
import {
  endLearningSession,
  estimateSessionSeconds,
  isDailyTimeLimitError,
  startLearningSession,
} from "../js/screen-time.js";
import {
  archiveStudent,
  beginStudentPractice,
  beginStudentPracticeByCharacter,
  beginStudentPracticeByStudentAndAvatar,
  createParentAccount,
  createStudent,
  getStudentDailyTimeBudget,
  endStudentPractice,
  getTeacherApplicationStatus,
  getPracticeToken,
  getStudentLearningTimeSummary,
  getActiveStudentPracticeProfile,
  listAccessibleStudents,
  onStudentLogout,
  restoreStudent,
  selectStudent,
  setStudentDifficulty,
  setStudentDailyTimeLimit,
  updateStudent,
} from "../js/students.js";
import {
  createStudentReview,
  createStructuredStudentReview,
  listStudentMessages,
  listStudentReviews,
  sendStudentMessage,
  updateStructuredStudentReview,
} from "../js/reviews.js";

const SAMPLE_RAW_TOKEN = "b".repeat(64);

describe("Supabase-backed services", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, "", "/");
    localStorage.clear();
    sessionStorage.clear();
    mocks.requireSupabase.mockReturnValue(mocks.supabase);
    mocks.supabase.auth.signUp.mockResolvedValue({ data: { user: { id: "adult-id" }, session: null }, error: null });
    mocks.supabase.auth.signInWithPassword.mockResolvedValue({ data: { user: { email: "adult@example.test" } }, error: null });
    mocks.supabase.auth.signOut.mockResolvedValue({ error: null });
    mocks.supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: { id: "adult-id", email: "adult@example.test" } } },
      error: null,
    });
    mocks.supabase.functions.invoke.mockResolvedValue({ data: { deleted: true }, error: null });
    mocks.supabase.rpc.mockResolvedValue({ data: { id: "row-id" }, error: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates an adult Auth account with display-name metadata and validates passwords", async () => {
    await expect(registerAdult({
      email: "adult@example.test",
      password: "short",
      fullName: "Adult",
    })).rejects.toThrow(/at least 10 characters/i);
    expect(mocks.supabase.auth.signUp).not.toHaveBeenCalled();

    await registerAdult({
      email: "adult@example.test",
      password: "long-enough-password",
      fullName: "  Adult Name ",
    });
    expect(mocks.supabase.auth.signUp).toHaveBeenCalledWith({
      email: "adult@example.test",
      password: "long-enough-password",
      options: {
        data: { full_name: "Adult Name", account_role: "parent" },
        emailRedirectTo: new URL("pages/login.html?role=parent", window.location.origin).href,
      },
    });
  });

  it("keeps the teacher role after account confirmation", async () => {
    window.history.replaceState({}, "", "/pages/login.html?role=teacher");
    await registerAdult({
      email: "teacher@example.test",
      password: "long-enough-password",
      fullName: "Teacher Name",
    });

    expect(mocks.supabase.auth.signUp.mock.calls[0][0].options.emailRedirectTo).toBe(
      new URL("pages/login.html?role=teacher", window.location.origin).href
    );
    expect(mocks.supabase.auth.signUp.mock.calls[0][0].options.data.account_role).toBe("teacher");
  });

  it("signs in with password and surfaces provider failures", async () => {
    await signIn("adult@example.test", "password");
    expect(mocks.supabase.auth.signInWithPassword).toHaveBeenCalledWith({
      email: "adult@example.test",
      password: "password",
    });
    mocks.supabase.auth.signInWithPassword.mockResolvedValueOnce({
      data: null,
      error: new Error("Invalid login"),
    });
    await expect(signIn("adult@example.test", "wrong")).rejects.toThrow("Invalid login");
  });

  it("creates and edits student profiles without collecting a learner secret", async () => {
    await createStudent({
      name: " Sam ",
      avatar: "green-leaf",
      deskNumber: 4,
      difficulty: "easy",
    });
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("create_student_at_desk", {
      p_name: "Sam",
      p_avatar: "green-leaf",
      p_desk_number: 4,
      p_secret_object: "apple",
      p_difficulty: "easy",
    });

    await updateStudent({ studentId: "student-id", name: "Sam", avatar: "sunny-owl" });
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("update_student", {
      p_student_id: "student-id",
      p_name: "Sam",
      p_avatar: "sunny-owl",
    });
    await setStudentDifficulty({ studentId: "student-id", difficulty: "medium" });
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("set_student_difficulty", {
      p_student_id: "student-id",
      p_difficulty: "medium",
    });
    await expect(setStudentDifficulty({ studentId: "student-id", difficulty: "extreme" })).rejects.toThrow(/difficulty/i);
    await expect(createStudent({ name: " ", avatar: "x" })).rejects.toThrow(/student name/i);
    await expect(createStudent({ name: "Sam", deskNumber: 7 })).rejects.toThrow(/six classroom desks/i);
    await expect(createStudent({ name: "Mia", deskNumber: 1, difficulty: "medium" }))
      .resolves.toBeDefined();
  });

  it("uses teacher-authorized RPCs for daily limits and validates the student time budget", async () => {
    await setStudentDailyTimeLimit({ studentId: "student-id", minutes: 45 });
    expect(mocks.supabase.rpc).toHaveBeenLastCalledWith("set_student_daily_time_limit", {
      p_student_id: "student-id",
      p_limit_minutes: 45,
    });
    await setStudentDailyTimeLimit({ studentId: "student-id", minutes: null });
    expect(mocks.supabase.rpc).toHaveBeenLastCalledWith("set_student_daily_time_limit", {
      p_student_id: "student-id",
      p_limit_minutes: null,
    });
    await expect(setStudentDailyTimeLimit({ studentId: "student-id", minutes: 4 }))
      .rejects.toThrow(/between 5 and 240 minutes/i);

    sessionStorage.setItem("bloompath.practiceToken", SAMPLE_RAW_TOKEN);
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: {
        daily_limit_minutes: 45,
        used_seconds: 900,
        remaining_seconds: 1800,
        resets_at: "2026-11-26T00:00:00Z",
      },
      error: null,
    });
    await expect(getStudentDailyTimeBudget("student-id")).resolves.toEqual({
      limitMinutes: 45,
      usedSeconds: 900,
      remainingSeconds: 1800,
      resetsAt: "2026-11-26T00:00:00Z",
    });
    expect(mocks.supabase.rpc).toHaveBeenLastCalledWith("get_student_daily_time_budget", {
      p_student_id: "student-id",
      p_practice_token: SAMPLE_RAW_TOKEN,
    });
    expect(isDailyTimeLimitError({
      message: "The Student daily learning time limit has been reached.",
    })).toBe(true);
    expect(isDailyTimeLimitError(new Error("network unavailable"))).toBe(false);
  });

  it("creates parent accounts only through the authenticated server function", async () => {
    await expect(createParentAccount({
      studentId: "123e4567-e89b-12d3-a456-426614174000",
      email: "parent@example.test",
      password: "short",
    })).rejects.toThrow(/10 and 128 characters/i);
    expect(mocks.supabase.functions.invoke).not.toHaveBeenCalled();

    mocks.supabase.functions.invoke.mockResolvedValueOnce({
      data: { parent: { id: "parent-id", email: "parent@example.test" } },
      error: null,
    });
    await expect(createParentAccount({
      studentId: "123e4567-e89b-12d3-a456-426614174000",
      email: " Parent@Example.Test ",
      password: "long-enough-password",
    })).resolves.toEqual({ id: "parent-id", email: "parent@example.test" });

    expect(mocks.supabase.functions.invoke).toHaveBeenCalledWith("create-parent-account", {
      body: {
        studentId: "123e4567-e89b-12d3-a456-426614174000",
        email: "parent@example.test",
        password: "long-enough-password",
      },
    });
  });

  it("reads the signed-in teacher access row through RLS instead of a status RPC", async () => {
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { status: "approved", submitted_at: "2026-01-01", decision_note: null },
        error: null,
      }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.supabase.from.mockReturnValue(query);

    await expect(getTeacherApplicationStatus()).resolves.toEqual([
      { status: "approved", submitted_at: "2026-01-01", decision_note: null },
    ]);
    expect(mocks.supabase.from).toHaveBeenCalledWith("teacher_applications");
    expect(query.select).toHaveBeenCalledWith("status, submitted_at, decision_note");
    expect(query.eq).toHaveBeenCalledWith("user_id", "adult-id");
    expect(mocks.supabase.rpc).not.toHaveBeenCalled();
  });

  it("keeps a missing teacher access row distinct from a missing account role", async () => {
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.supabase.from.mockReturnValue(query);

    await expect(getTeacherApplicationStatus()).resolves.toEqual([]);
    expect(mocks.supabase.rpc).not.toHaveBeenCalled();
  });

  it("surfaces teacher-access query errors instead of treating them as parent role", async () => {
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: null,
        error: new Error("Teacher access query failed"),
      }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.supabase.from.mockReturnValue(query);

    await expect(getTeacherApplicationStatus()).rejects.toThrow("Teacher access query failed");
    expect(mocks.supabase.rpc).not.toHaveBeenCalled();
  });

  it("returns an empty accessible-student list when none are linked and preserves query errors", async () => {
    const query = {
      select: vi.fn(),
      order: vi.fn(),
    };
    query.select.mockReturnValue(query);
    query.order
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: null, error: new Error("Database unavailable") });
    mocks.supabase.from.mockReturnValue(query);

    await expect(listAccessibleStudents()).resolves.toEqual([]);
    await expect(listAccessibleStudents()).rejects.toThrow("Database unavailable");
    expect(mocks.supabase.from).toHaveBeenCalledWith("students");
    expect(query.select).toHaveBeenCalledWith("id, name, avatar, difficulty, owner_id, is_active, desk_number, daily_time_limit_minutes, created_at");
    expect(query.order).toHaveBeenCalledWith("created_at", { ascending: true });
  });

  it("creates and reads immutable teacher reviews without exposing edit or delete calls", async () => {
    await createStudentReview({
      studentId: "student-id",
      reviewType: "observation",
      content: "Strong matching skills.",
    });

    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.supabase.from.mockReturnValue(query);
    await listStudentReviews("student-id");

    expect(mocks.supabase.rpc).toHaveBeenCalledWith("create_student_review", {
      p_student_id: "student-id",
      p_review_type: "observation",
      p_content: "Strong matching skills.",
    });
    expect(query.select).toHaveBeenCalledWith(
      "id, student_id, teacher_id, teacher_name_snapshot, review_type, content, created_at, updated_at"
    );
    await expect(createStudentReview({
      studentId: "student-id",
      reviewType: "unknown",
      content: "Feedback",
    })).rejects.toThrow(/valid teacher review type/i);
  });

  it("persists structured reviews and parent-teacher messages through secured Supabase RPCs", async () => {
    await createStructuredStudentReview({
      studentId: "student-id",
      reviewType: "review",
      content: "Growing confidence.",
      ratings: { memory: 4 },
      sections: { strengths: "Enjoys matching games." },
    });
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("create_structured_student_review", {
      p_student_id: "student-id",
      p_review_type: "review",
      p_content: "Growing confidence.",
      p_ratings: { memory: 4 },
      p_sections: { strengths: "Enjoys matching games." },
    });

    await sendStudentMessage({ studentId: "student-id", body: "How can we practise at home?" });
    expect(mocks.supabase.rpc).toHaveBeenLastCalledWith("send_student_message", {
      p_student_id: "student-id",
      p_body: "How can we practise at home?",
      p_review_id: null,
    });

    await updateStructuredStudentReview({
      reviewId: "123e4567-e89b-12d3-a456-426614174000",
      reviewType: "observation",
      content: "Updated observation.",
      ratings: { memory: 5 },
      sections: { strengths: "Great focus today." },
    });
    expect(mocks.supabase.rpc).toHaveBeenLastCalledWith("update_structured_student_review", {
      p_review_id: "123e4567-e89b-12d3-a456-426614174000",
      p_review_type: "observation",
      p_content: "Updated observation.",
      p_ratings: { memory: 5 },
      p_sections: { strengths: "Great focus today." },
    });

    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.supabase.from.mockReturnValue(query);
    await expect(listStudentMessages("student-id")).resolves.toEqual([]);
    expect(mocks.supabase.from).toHaveBeenCalledWith("student_messages");
    expect(query.order).toHaveBeenCalledWith("created_at", { ascending: true });
  });

  it("archives and restores student profiles through teacher-checked RPCs", async () => {
    await archiveStudent("student-id");
    await restoreStudent("student-id");
    expect(mocks.supabase.rpc).toHaveBeenNthCalledWith(1, "archive_student", {
      p_student_id: "student-id",
    });
    expect(mocks.supabase.rpc).toHaveBeenNthCalledWith(2, "restore_student", {
      p_student_id: "student-id",
    });
  });

  it("retrieves and updates only the signed-in adult profile", async () => {
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      single: vi.fn().mockResolvedValue({
        data: { id: "adult-id", full_name: "Adult Name", account_role: "teacher" },
        error: null,
      }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.supabase.from.mockReturnValue(query);

    await expect(getMyProfile()).resolves.toEqual({
      id: "adult-id",
      full_name: "Adult Name",
      account_role: "teacher",
    });
    expect(mocks.supabase.from).toHaveBeenCalledWith("profiles");
    expect(query.select).toHaveBeenCalledWith("id, full_name, account_role, created_at");
    expect(query.eq).toHaveBeenCalledWith("id", "adult-id");

    await updateMyProfile("  New Name ");
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("update_my_profile", {
      p_full_name: "New Name",
    });
  });

  it("keeps ownership-transfer codes hashed and separate from invitations", async () => {
    const result = await requestOwnershipTransfer({
      studentId: "student-id",
      recipientEmail: "teacher@example.test",
    });
    expect(result.code).toMatch(/^[A-Z2-9]{24}$/);
    const [rpcName, params] = mocks.supabase.rpc.mock.calls[0];
    expect(rpcName).toBe("request_ownership_transfer");
    expect(params.p_code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(params.p_code_hash).not.toBe(result.code);
    expect(params.p_recipient_email).toBe("teacher@example.test");
  });

  it("accepts only well-formed ownership-transfer codes", async () => {
    await acceptOwnershipTransfer("ABCDEFGHJKLMNPQRSTUVWXYZ234567");
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("accept_ownership_transfer", {
      p_code_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    await expect(acceptOwnershipTransfer("tiny")).rejects.toThrow(/valid ownership transfer code/i);
  });

  it("rejects cloud scores without server-verified responses and submits attempts via submit_activity_attempt", async () => {
    sessionStorage.setItem("bloompath.cloudStudent", "student-id");
    sessionStorage.setItem("bloompath.practiceToken", SAMPLE_RAW_TOKEN);

    // Legacy summary-only calls without responses must fail closed and never call save_progress.
    const rejected = await saveResult({
      activityId: "find-the-letter",
      category: "academics",
      correct: 4,
      total: 4,
    });
    expect(rejected).toBe(false);
    expect(mocks.supabase.rpc).not.toHaveBeenCalled();
    expect(localStorage.getItem("bloompath.progress")).toBeNull();

    const responses = [{ selectedIndex: 0, firstTry: true }];
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: { score: 1, total: 1, is_first_completion: true },
      error: null,
    });
    await expect(submitActivityAttempt({
      activityId: "find-the-letter",
      responses,
      turns: 2,
    })).resolves.toEqual({ score: 1, total: 1, is_first_completion: true });

    expect(mocks.supabase.rpc).toHaveBeenCalledWith("submit_activity_attempt", {
      p_student_id: "student-id",
      p_activity_id: "find-the-letter",
      p_responses: responses,
      p_turns: 2,
      p_practice_token: SAMPLE_RAW_TOKEN,
    });
    expect(localStorage.getItem("bloompath.progress")).toBeNull();
  });

  it("retrieves activity completion from the RLS-protected student progress view using raw token", async () => {
    sessionStorage.setItem("bloompath.cloudStudent", "student-id");
    sessionStorage.setItem("bloompath.practiceToken", SAMPLE_RAW_TOKEN);
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: [
        { activity_id: "find-the-letter" },
        { activity_id: "find-the-letter" },
        { activity_id: "matching-pairs" },
      ],
      error: null,
    });
    await expect(getActiveProgressStats("ignored-local-profile")).resolves.toEqual({
      completedIds: new Set(["find-the-letter", "matching-pairs"]),
      stars: 2,
      totalRuns: 3,
    });
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("get_student_practice_progress", {
      p_student_id: "student-id",
      p_practice_token: SAMPLE_RAW_TOKEN,
    });
  });

  it("tracks sessions via RPC and checks account deletion with reauthentication", async () => {
    await startLearningSession("student-id", "morning-routine");
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("start_learning_session", {
      p_student_id: "student-id",
      p_activity_id: "morning-routine",
    });

    await endLearningSession("session-id");
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("end_learning_session", { p_session_id: "session-id" });

    await deleteAdultAccount("current-password");
    expect(mocks.supabase.auth.signInWithPassword).toHaveBeenCalledWith({
      email: "adult@example.test",
      password: "current-password",
    });
    expect(mocks.supabase.functions.invoke).toHaveBeenCalledWith("delete-account", { method: "POST" });
  });

  it("loads the protected total and per-activity learning-time summary", async () => {
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: {
        total_seconds: 3665,
        activities: [
          { activity_id: "find-the-letter", duration_seconds: 3650 },
          { activity_id: null, duration_seconds: 15 },
        ],
      },
      error: null,
    });

    await expect(getStudentLearningTimeSummary("student-id")).resolves.toEqual({
      totalSeconds: 3665,
      activities: [
        { activityId: "find-the-letter", durationSeconds: 3650 },
        { activityId: null, durationSeconds: 15 },
      ],
    });
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("get_student_learning_time_summary", {
      p_student_id: "student-id",
    });
  });

  it("caps interrupted screen-time at two minutes after the last heartbeat", () => {
    const start = "2026-04-04T10:00:00.000Z";
    const lastSeen = "2026-04-04T10:05:00.000Z";
    expect(estimateSessionSeconds(start, lastSeen, Date.parse("2026-04-04T10:20:00.000Z"))).toBe(420);
    expect(estimateSessionSeconds(start, lastSeen, Date.parse("2026-04-04T10:05:30.000Z"))).toBe(330);
    expect(estimateSessionSeconds("invalid", lastSeen)).toBe(0);
  });

  it("creates a server-issued practice token for teacher-supervised student entry", async () => {
    const studentId = "11111111-1111-4111-8111-111111111111";
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: [{ practice_token: SAMPLE_RAW_TOKEN, expires_at: "2026-11-28T00:00:00Z" }],
      error: null,
    });
    await beginStudentPractice(studentId);
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("start_student_practice", {
      p_student_id: studentId,
    });
    expect(sessionStorage.getItem("bloompath.cloudStudent")).toBe(studentId);
    expect(sessionStorage.getItem("bloompath.practiceToken")).toBe(SAMPLE_RAW_TOKEN);

    expect(mocks.supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(sessionStorage.getItem("bloompath.practiceToken")).toBe(SAMPLE_RAW_TOKEN);
  });

  it("logs the underlying Supabase error and clears state if start_student_practice fails or omits a token", async () => {
    const studentId = "11111111-1111-4111-8111-111111111111";
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const rpcError = Object.assign(new Error("Only the student's approved teacher can start classroom practice."), {
      code: "P0001",
      details: null,
      hint: null,
    });
    mocks.supabase.rpc.mockResolvedValueOnce({ data: null, error: rpcError });

    await expect(beginStudentPractice(studentId)).rejects.toThrow(/approved teacher/i);
    expect(errorSpy).toHaveBeenCalledWith(
      "beginStudentPractice failed:",
      "Only the student's approved teacher can start classroom practice.",
      expect.objectContaining({ code: "P0001" })
    );
    expect(sessionStorage.getItem("bloompath.cloudStudent")).toBeNull();
    expect(sessionStorage.getItem("bloompath.practiceToken")).toBeNull();

    mocks.supabase.rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(beginStudentPractice(studentId)).rejects.toThrow(/valid student practice session/i);
    expect(errorSpy).toHaveBeenCalledWith(
      "start_student_practice returned no practice_token.",
      { studentId, data: [] }
    );
    errorSpy.mockRestore();
  });

  it("supports character-only student entry without a classroom code or adult session", async () => {
    const studentId = "11111111-1111-4111-8111-111111111111";
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: [{
        practice_token: SAMPLE_RAW_TOKEN,
        expires_at: "2026-12-17T00:00:00Z",
        student_id: studentId,
        name: "Mia",
        avatar: "happy-bunny",
        difficulty: "easy",
      }],
      error: null,
    });

    await beginStudentPracticeByCharacter("happy-bunny");
    expect(mocks.supabase.rpc).toHaveBeenLastCalledWith("start_student_practice_by_avatar", {
      p_avatar: "happy-bunny",
    });
    expect(sessionStorage.getItem("bloompath.cloudStudent")).toBe(studentId);
    expect(sessionStorage.getItem("bloompath.practiceToken")).toBe(SAMPLE_RAW_TOKEN);
    expect(sessionStorage.getItem("bloompath.cloudStudentAvatar")).toBe("happy-bunny");
  });

  it("supports name-first then character student entry without an adult session", async () => {
    const studentId = "11111111-1111-4111-8111-111111111111";
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: [{
        practice_token: SAMPLE_RAW_TOKEN,
        expires_at: "2026-12-17T00:00:00Z",
        student_id: studentId,
        name: "Mia",
        avatar: "sunny-owl",
        difficulty: "hard",
      }],
      error: null,
    });

    await beginStudentPracticeByStudentAndAvatar(studentId, "sunny-owl");
    expect(mocks.supabase.rpc).toHaveBeenLastCalledWith("start_student_practice_for_student", {
      p_student_id: studentId,
      p_avatar: "sunny-owl",
    });
    expect(sessionStorage.getItem("bloompath.cloudStudent")).toBe(studentId);
    expect(sessionStorage.getItem("bloompath.practiceToken")).toBe(SAMPLE_RAW_TOKEN);
    expect(sessionStorage.getItem("bloompath.cloudStudentAvatar")).toBe("sunny-owl");
  });

  it("clears legacy practiceTokenHash entries if present", () => {
    sessionStorage.setItem("bloompath.practiceTokenHash", "c".repeat(64));
    expect(getPracticeToken()).toBeNull();
    expect(sessionStorage.getItem("bloompath.practiceTokenHash")).toBeNull();
  });

  it("requires logout before selecting a different cloud student", async () => {
    sessionStorage.setItem("bloompath.cloudStudent", "11111111-1111-4111-8111-111111111111");
    expect(() => selectStudent("22222222-2222-4222-8222-222222222222"))
      .toThrow(/log out of the current learner/i);
    await expect(beginStudentPractice("22222222-2222-4222-8222-222222222222"))
      .rejects.toThrow(/log out of the current learner/i);
    expect(mocks.supabase.rpc).not.toHaveBeenCalled();
  });

  it("removes the selected cloud student on logout", async () => {
    sessionStorage.setItem("bloompath.cloudStudent", "student-id");
    await signOut();
    expect(sessionStorage.getItem("bloompath.cloudStudent")).toBeNull();
    expect(localStorage.getItem("bloompath.studentLogoutSignal")).toBeTruthy();
  });

  it("validates the active student's profile with its raw session token", async () => {
    sessionStorage.setItem("bloompath.cloudStudent", "student-id");
    sessionStorage.setItem("bloompath.practiceToken", SAMPLE_RAW_TOKEN);
    mocks.supabase.rpc.mockResolvedValueOnce({
      data: [{ id: "student-id", name: "Sam", avatar: "🌱", difficulty: "easy" }],
      error: null,
    });

    await expect(getActiveStudentPracticeProfile()).resolves.toEqual({
      id: "student-id",
      name: "Sam",
      avatar: "🌱",
      difficulty: "easy",
      isCloud: true,
    });
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("get_student_practice_profile", {
      p_student_id: "student-id",
      p_practice_token: SAMPLE_RAW_TOKEN,
    });
  });

  it("ends the server practice session and clears browser student state on logout", async () => {
    sessionStorage.setItem("bloompath.cloudStudent", "student-id");
    sessionStorage.setItem("bloompath.practiceToken", SAMPLE_RAW_TOKEN);
    await endStudentPractice();
    expect(mocks.supabase.rpc).toHaveBeenCalledWith("end_student_practice", {
      p_student_id: "student-id",
      p_practice_token: SAMPLE_RAW_TOKEN,
    });
    expect(sessionStorage.getItem("bloompath.cloudStudent")).toBeNull();
    expect(sessionStorage.getItem("bloompath.practiceToken")).toBeNull();
  });

  it("notifies other open student pages when a session ends", () => {
    const callback = vi.fn();
    const unsubscribe = onStudentLogout(callback);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "bloompath.studentLogoutSignal",
      newValue: "logout",
    }));
    unsubscribe();
    expect(callback).toHaveBeenCalledOnce();
  });
});
