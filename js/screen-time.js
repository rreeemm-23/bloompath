import { requireSupabase } from "./supabase.js";
import { getPracticeToken } from "./students.js";
import { getActiveProfile } from "./profiles.js";

const HEARTBEAT_INTERVAL_MS = 45_000;
const DISPLAY_INTERVAL_MS = 1_000;
const LOCAL_LEARNING_TIME_KEY = "bloompath.learningTime";
const MAX_LOCAL_TIME_SEGMENTS = 1_000;
let currentSessionId;
let heartbeatTimer;
let currentPracticeToken;

export function estimateSessionSeconds(startedAt, lastSeenAt, now = Date.now()) {
  const start = Date.parse(startedAt);
  const lastSeen = Date.parse(lastSeenAt);
  if (!Number.isFinite(start) || !Number.isFinite(lastSeen) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.floor((Math.min(now, lastSeen + 120_000) - start) / 1000));
}

export function formatElapsedTime(totalSeconds) {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainder = seconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

export function isDailyTimeLimitError(error) {
  return typeof error?.message === "string" &&
    error.message.toLowerCase().includes("daily learning time limit has been reached");
}

function readLocalTimeSegments() {
  try {
    const stored = JSON.parse(localStorage.getItem(LOCAL_LEARNING_TIME_KEY));
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function saveLocalTimeSegment(profileId, activityId, elapsedMilliseconds) {
  if (!profileId || elapsedMilliseconds <= 0) return;
  try {
    const segments = readLocalTimeSegments();
    segments.push({
      profileId,
      activityId,
      elapsedMilliseconds: Math.floor(elapsedMilliseconds),
      recordedAt: new Date().toISOString(),
    });
    localStorage.setItem(
      LOCAL_LEARNING_TIME_KEY,
      JSON.stringify(segments.slice(-MAX_LOCAL_TIME_SEGMENTS))
    );
  } catch (error) {
    console.error("Could not save this Student's local learning time.", error);
  }
}

export function getLocalLearningTime(profileId) {
  const totals = new Map();
  let totalMilliseconds = 0;
  for (const segment of readLocalTimeSegments()) {
    if (
      segment?.profileId !== profileId ||
      typeof segment.activityId !== "string" ||
      !Number.isFinite(segment.elapsedMilliseconds) ||
      segment.elapsedMilliseconds < 0
    ) continue;
    totals.set(
      segment.activityId,
      (totals.get(segment.activityId) || 0) + segment.elapsedMilliseconds
    );
    totalMilliseconds += segment.elapsedMilliseconds;
  }
  const activities = [...totals].map(([activityId, elapsedMilliseconds]) => ({
    activityId,
    durationSeconds: Math.floor(elapsedMilliseconds / 1_000),
  }));
  return {
    totalSeconds: Math.floor(totalMilliseconds / 1_000),
    activities,
  };
}

async function sessionRpc(name, args) {
  const { data, error } = await requireSupabase().rpc(name, args);
  if (error) throw error;
  return data;
}

export async function startLearningSession(studentId, activityId = null) {
  if (!studentId) throw new Error("Choose a student before starting a learning session.");
  const practiceToken = getPracticeToken();
  const sessionId = await sessionRpc(
    practiceToken ? "start_student_learning_session" : "start_learning_session",
    {
      p_student_id: studentId,
      p_activity_id: activityId,
      ...(practiceToken ? { p_practice_token: practiceToken } : {}),
    }
  );
  currentSessionId = sessionId;
  currentPracticeToken = practiceToken;
  return sessionId;
}

export async function heartbeatLearningSession(sessionId = currentSessionId) {
  if (!sessionId) return false;
  if (currentPracticeToken) {
    await sessionRpc("heartbeat_student_learning_session", {
      p_session_id: sessionId,
      p_practice_token: currentPracticeToken,
    });
  } else {
    await sessionRpc("heartbeat_learning_session", { p_session_id: sessionId });
  }
  return true;
}

export async function endLearningSession(sessionId = currentSessionId) {
  if (!sessionId) return false;
  const result = currentPracticeToken
    ? await sessionRpc("end_student_learning_session", {
        p_session_id: sessionId,
        p_practice_token: currentPracticeToken,
      })
    : await sessionRpc("end_learning_session", { p_session_id: sessionId });
  if (sessionId === currentSessionId) {
    currentSessionId = undefined;
    currentPracticeToken = undefined;
  }
  return result;
}

export function startPageSession(
  studentId,
  activityId,
  { onElapsed, maxElapsedSeconds = null, onLimitReached } = {}
) {
  if (
    maxElapsedSeconds !== null &&
    (!Number.isSafeInteger(maxElapsedSeconds) || maxElapsedSeconds < 0)
  ) {
    throw new Error("The daily learning-time balance is invalid.");
  }
  const localProfileId = studentId ? null : getActiveProfile()?.id || "guest";
  let active = true;
  let userPaused = false;
  let visible = document.visibilityState !== "hidden";
  let segmentStartedAt = null;
  let accumulatedMilliseconds = 0;
  let displayTimer;
  let sessionId;
  let pendingSessionStart;
  let limitTriggered = false;

  const shouldCount = () => active && !userPaused && visible;
  const elapsedMilliseconds = () =>
    accumulatedMilliseconds + (segmentStartedAt === null ? 0 : Date.now() - segmentStartedAt);
  const elapsedSeconds = () => Math.floor(elapsedMilliseconds() / 1_000);

  function reportElapsed() {
    const seconds = elapsedSeconds();
    onElapsed?.(seconds);
    if (
      maxElapsedSeconds !== null &&
      !limitTriggered &&
      seconds >= maxElapsedSeconds
    ) {
      limitTriggered = true;
      void stop();
      onLimitReached?.();
    }
  }

  async function closeCloudSession() {
    if (heartbeatTimer) window.clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
    if (pendingSessionStart) await pendingSessionStart.catch(() => {});
    if (!sessionId) return;
    const endingId = sessionId;
    sessionId = undefined;
    try {
      await endLearningSession(endingId);
    } catch (error) {
      console.error("Could not close the learning session.", error);
    }
  }

  async function openCloudSession() {
    if (!studentId || !shouldCount() || sessionId || pendingSessionStart) return;
    const request = startLearningSession(studentId, activityId);
    pendingSessionStart = request;
    try {
      const startedId = await request;
      if (pendingSessionStart === request) pendingSessionStart = undefined;
      sessionId = startedId;
      if (shouldCount()) {
        heartbeatTimer = window.setInterval(() => {
          if (shouldCount() && sessionId) {
            heartbeatLearningSession(sessionId).catch((error) => {
              console.error("Could not update the learning session.", error);
            });
          }
        }, HEARTBEAT_INTERVAL_MS);
      } else {
        await closeCloudSession();
      }
    } catch (error) {
      if (pendingSessionStart === request) pendingSessionStart = undefined;
      console.error("Could not start the learning session.", error);
    }
  }

  function beginSegment() {
    if (!shouldCount() || segmentStartedAt !== null) return;
    segmentStartedAt = Date.now();
    reportElapsed();
    displayTimer = window.setInterval(reportElapsed, DISPLAY_INTERVAL_MS);
    void openCloudSession();
  }

  async function endSegment() {
    if (segmentStartedAt !== null) {
      const segmentMilliseconds = Math.max(0, Date.now() - segmentStartedAt);
      accumulatedMilliseconds += segmentMilliseconds;
      segmentStartedAt = null;
      if (displayTimer) window.clearInterval(displayTimer);
      displayTimer = undefined;
      if (localProfileId) {
        saveLocalTimeSegment(localProfileId, activityId, segmentMilliseconds);
      }
      reportElapsed();
    }
    await closeCloudSession();
  }

  async function pause() {
    if (!active || userPaused) return;
    userPaused = true;
    await endSegment();
  }

  function resume() {
    if (!active || !userPaused) return;
    userPaused = false;
    beginSegment();
  }

  async function stop() {
    if (!active) return;
    active = false;
    await endSegment();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
  }

  function onVisibilityChange() {
    visible = document.visibilityState !== "hidden";
    if (visible) beginSegment();
    else endSegment().catch((error) => console.error("Could not pause the learning session.", error));
  }

  function onPageHide() {
    visible = false;
    endSegment().catch((error) => console.error("Could not pause the learning session.", error));
  }

  function onPageShow(event) {
    if (!event.persisted) return;
    visible = document.visibilityState !== "hidden";
    beginSegment();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  beginSegment();

  return {
    pause,
    resume,
    stop,
    getElapsedSeconds: elapsedSeconds,
  };
}
