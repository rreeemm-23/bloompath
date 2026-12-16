import { requireSupabase } from "./supabase.js";

function requireReviewText(value, label, maxLen = 4000) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLen) {
    throw new Error(`${label} must be between 1 and ${maxLen} characters.`);
  }
  return value.trim();
}

function requireReviewType(value) {
  if (!["review", "observation", "feedback"].includes(value)) {
    throw new Error("Choose a valid teacher review type.");
  }
  return value;
}

export async function listStudentReviews(studentId) {
  const { data, error } = await requireSupabase()
    .from("student_reviews")
    .select("id, student_id, teacher_id, teacher_name_snapshot, review_type, content, created_at, updated_at")
    .eq("student_id", studentId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}

export async function listStructuredStudentReviews(studentId) {
  const { data, error } = await requireSupabase()
    .from("student_reviews")
    .select(
      "id, student_id, teacher_id, teacher_name_snapshot, review_type, content, " +
      "rating_attention, rating_memory, rating_communication, rating_independence, rating_task_completion, " +
      "strengths, areas_for_improvement, observed_difficulties, classroom_observations, parent_suggestions, " +
      "created_at, updated_at"
    )
    .eq("student_id", studentId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function createStudentReview({ studentId, reviewType, content }) {
  const { data, error } = await requireSupabase().rpc("create_student_review", {
    p_student_id: studentId,
    p_review_type: requireReviewType(reviewType),
    p_content: requireReviewText(content, "Teacher feedback"),
  });
  if (error) throw error;
  return data;
}

export async function createStructuredStudentReview({
  studentId,
  reviewType,
  content,
  ratings = {},
  sections = {},
}) {
  const cleanRatings = {};
  for (const key of ["attention", "memory", "communication", "independence", "task_completion"]) {
    const val = Number(ratings[key]);
    if (Number.isInteger(val) && val >= 1 && val <= 5) {
      cleanRatings[key] = val;
    }
  }

  const cleanSections = {};
  for (const key of [
    "strengths",
    "areas_for_improvement",
    "observed_difficulties",
    "classroom_observations",
    "parent_suggestions",
  ]) {
    const text = typeof sections[key] === "string" ? sections[key].trim() : "";
    if (text) cleanSections[key] = text.slice(0, 1500);
  }

  const summarySource =
    (typeof content === "string" && content.trim()) ||
    cleanSections.classroom_observations ||
    cleanSections.strengths ||
    "Structured teacher review";

  const { data, error } = await requireSupabase().rpc("create_structured_student_review", {
    p_student_id: studentId,
    p_review_type: requireReviewType(reviewType),
    p_content: requireReviewText(summarySource, "Teacher review"),
    p_ratings: cleanRatings,
    p_sections: cleanSections,
  });
  if (error) throw error;
  return data;
}

export async function updateStructuredStudentReview({
  reviewId,
  reviewType,
  content,
  ratings = {},
  sections = {},
}) {
  if (typeof reviewId !== "string" || !/^[0-9a-f-]{36}$/i.test(reviewId)) {
    throw new Error("Choose a valid review to update.");
  }

  const cleanRatings = {};
  for (const key of ["attention", "memory", "communication", "independence", "task_completion"]) {
    const val = Number(ratings[key]);
    if (Number.isInteger(val) && val >= 1 && val <= 5) {
      cleanRatings[key] = val;
    }
  }

  const cleanSections = {};
  for (const key of [
    "strengths",
    "areas_for_improvement",
    "observed_difficulties",
    "classroom_observations",
    "parent_suggestions",
  ]) {
    const text = typeof sections[key] === "string" ? sections[key].trim() : "";
    if (text) cleanSections[key] = text.slice(0, 1500);
  }

  const summarySource =
    (typeof content === "string" && content.trim()) ||
    cleanSections.classroom_observations ||
    cleanSections.strengths ||
    "Structured teacher review";

  const { data, error } = await requireSupabase().rpc("update_structured_student_review", {
    p_review_id: reviewId,
    p_review_type: requireReviewType(reviewType),
    p_content: requireReviewText(summarySource, "Teacher review"),
    p_ratings: cleanRatings,
    p_sections: cleanSections,
  });
  if (error) throw error;
  return data;
}

export function subscribeToStudentMessages(studentId, onUpdate) {
  if (typeof studentId !== "string" || !studentId || typeof onUpdate !== "function") {
    return () => {};
  }
  try {
    const supabase = requireSupabase();
    if (typeof supabase?.channel !== "function") return () => {};
    const channel = supabase
      .channel(`bloompath-student-messages-${studentId}-${Math.random().toString(36).slice(2, 8)}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "student_messages",
          filter: `student_id=eq.${studentId}`,
        },
        (payload) => {
          onUpdate(payload?.new || null);
        }
      )
      .subscribe();
    return () => {
      if (typeof supabase.removeChannel === "function") {
        void supabase.removeChannel(channel);
      } else if (typeof channel?.unsubscribe === "function") {
        void channel.unsubscribe();
      }
    };
  } catch {
    return () => {};
  }
}

export async function listStudentMessages(studentId) {
  const { data, error } = await requireSupabase()
    .from("student_messages")
    .select("id, student_id, sender_id, sender_role, sender_name_snapshot, review_id, body, created_at")
    .eq("student_id", studentId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function sendStudentMessage({ studentId, body, reviewId = null }) {
  const { data, error } = await requireSupabase().rpc("send_student_message", {
    p_student_id: studentId,
    p_body: requireReviewText(body, "Message", 2000),
    p_review_id: reviewId || null,
  });
  if (error) throw error;
  return data;
}

export async function listAppNotifications() {
  const { data, error } = await requireSupabase()
    .from("app_notifications")
    .select("id, student_id, event_type, ref_id, actor_name, summary, is_read, read_at, created_at")
    .order("created_at", { ascending: false })
    .limit(30);
  if (error) throw error;
  return data || [];
}

export async function markStudentNotificationsRead(studentId = null) {
  const { data, error } = await requireSupabase().rpc("mark_student_notifications_read", {
    p_student_id: studentId || null,
  });
  if (error) throw error;
  return data;
}
