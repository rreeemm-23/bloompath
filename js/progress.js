import { getActiveProfile } from "./profiles.js";
import {
  getActiveCloudStudent,
  getActiveStudentId,
  getActiveStudentPracticeProgress,
  getPracticeToken,
} from "./students.js";
import { requireSupabase } from "./supabase.js";

const RESULTS_KEY = "bloompath.progress";
const MAX_RESULTS_PER_PROFILE = 100; // caps storage per student so one user never erases another

function readAll() {
  try {
    const data = JSON.parse(localStorage.getItem(RESULTS_KEY));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function capPerProfile(list) {
  const counts = new Map();
  const kept = [];
  // Walk newest-to-oldest so each profile retains its latest results.
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (!entry || typeof entry.profileId !== "string") continue;
    const count = counts.get(entry.profileId) || 0;
    if (count < MAX_RESULTS_PER_PROFILE) {
      counts.set(entry.profileId, count + 1);
      kept.push(entry);
    }
  }
  return kept.reverse();
}

function writeAll(list) {
  try {
    localStorage.setItem(RESULTS_KEY, JSON.stringify(capPerProfile(list)));
    return true;
  } catch {
    return false;
  }
}

export async function getActivityQuestions(activityId) {
  const studentId = getActiveStudentId();
  if (!studentId) throw new Error("Choose a student before starting an activity.");
  if (typeof activityId !== "string" || !activityId.trim()) {
    throw new Error("A valid activity ID is required.");
  }

  const { data, error } = await requireSupabase().rpc("get_activity_questions", {
    p_activity_id: activityId.trim(),
    p_student_id: studentId,
    p_practice_token: getPracticeToken(),
  });
  if (error) throw error;
  return data;
}

export async function checkQuestionAnswer(activityId, questionIndex, answerPayload) {
  const studentId = getActiveStudentId();
  if (!studentId) throw new Error("Choose a student before checking an answer.");
  if (!Number.isInteger(questionIndex) || questionIndex < 0) {
    throw new Error("A valid question step is required.");
  }

  const { data, error } = await requireSupabase().rpc("check_question_answer", {
    p_student_id: studentId,
    p_activity_id: String(activityId ?? "").trim(),
    p_question_index: questionIndex,
    p_answer: answerPayload ?? {},
    p_practice_token: getPracticeToken(),
  });
  if (error) throw error;
  return Boolean(data);
}

export async function submitActivityAttempt({ activityId, responses, turns = null }) {
  const studentId = getActiveStudentId();
  if (!studentId) throw new Error("Choose a student before submitting an activity attempt.");
  if (typeof activityId !== "string" || !activityId.trim()) {
    throw new Error("A valid activity ID is required.");
  }
  if (!Array.isArray(responses)) {
    throw new Error("Activity responses must be an array.");
  }
  if (turns !== null && (!Number.isInteger(turns) || turns <= 0)) {
    throw new Error("Turns must be a positive integer.");
  }

  const { data, error } = await requireSupabase().rpc("submit_activity_attempt", {
    p_student_id: studentId,
    p_activity_id: activityId.trim(),
    p_responses: responses,
    p_turns: turns,
    p_practice_token: getPracticeToken(),
  });
  if (error) throw error;
  return data;
}

// Saves one finished activity for the active profile. Returns true if saved.
// Cloud students require server-verified responses via submit_activity_attempt;
// untrusted client-submitted scores are never accepted.
export async function saveResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;

  const { activityId, category, correct, total, turns, responses } = result;
  const studentId = getActiveStudentId();
  if (studentId) {
    if (!Array.isArray(responses)) {
      console.error("Cloud progress requires server-verified activity responses.");
      return false;
    }
    try {
      await submitActivityAttempt({
        activityId,
        responses,
        turns: turns ?? null,
      });
      return true;
    } catch (error) {
      console.error("Could not save student progress to BloomPath.", error);
      return false;
    }
  }

  if (
    typeof activityId !== "string" ||
    !activityId.trim() ||
    typeof category !== "string" ||
    !category.trim() ||
    !Number.isInteger(correct) ||
    !Number.isInteger(total) ||
    correct < 0 ||
    total <= 0 ||
    correct > total ||
    (turns !== undefined && (!Number.isInteger(turns) || turns <= 0))
  ) {
    return false;
  }

  const profile = getActiveProfile();
  if (!profile) return false;
  const list = readAll();
  const entry = {
    profileId: profile.id,
    activityId,
    category,
    correct,
    total,
    finishedAt: new Date().toISOString(),
  };
  if (typeof turns === "number") entry.turns = turns;
  list.push(entry);
  return writeAll(list);
}

// Which activities has this profile finished at least once?
export async function getCompletedActivityIds(profileId) {
  const done = new Set();
  for (const result of readAll()) {
    if (result.profileId === profileId) done.add(result.activityId);
  }
  return done;
}

// Summary of stars & completions for one profile.
export async function getProfileStats(profileId) {
  const completedIds = new Set();
  let totalRuns = 0;
  for (const result of readAll()) {
    if (result.profileId === profileId) {
      completedIds.add(result.activityId);
      totalRuns += 1;
    }
  }
  return {
    completedIds,
    stars: completedIds.size,
    totalRuns,
  };
}

export async function getActiveProgressStats(profileId) {
  const student = getActiveCloudStudent();
  if (!student) return getProfileStats(profileId);

  const data = await getActiveStudentPracticeProgress();
  const completedIds = new Set(data.map((row) => row.activity_id));
  return {
    completedIds,
    stars: completedIds.size,
    totalRuns: data.length,
  };
}

// Used when a profile is removed.
export async function deleteResultsFor(profileId) {
  return writeAll(readAll().filter((result) => result.profileId !== profileId));
}

// Clears all saved progress on this device.
export async function clearAllResults() {
  try {
    localStorage.removeItem(RESULTS_KEY);
    return true;
  } catch {
    return false;
  }
}
