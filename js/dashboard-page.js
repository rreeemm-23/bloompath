import {
  deleteAdultAccount,
  getMyProfile,
  getSession,
  onAuthStateChange,
  signOut,
  updateMyProfile,
} from "./auth.js";
import {
  cancelOwnershipTransfer,
  requestOwnershipTransfer,
} from "./ownership-transfers.js";
import {
  archiveStudent,
  beginStudentPractice,
  createParentAccount,
  createStudent,
  getPendingTeacherApplications,
  getStudentLearningTimeSummary,
  getTeacherApplicationStatus,
  getTeacherClassroomStatus,
  listAccessibleStudents,
  listLearningSessions,
  listStudentAccess,
  listStudentProgress,
  listStudentQuestionAttempts,
  recoverStudentOwnership,
  removeStudentAccess,
  restoreStudent,
  reviewTeacherApplication,
  rotateTeacherClassroomCode,
  setStudentDifficulty,
  setStudentDailyTimeLimit,
  setStudentSecretObject,
  updateStudent,
} from "./students.js";
import { requireSupabase } from "./supabase.js";
import { estimateSessionSeconds, formatElapsedTime } from "./screen-time.js";
import {
  createStructuredStudentReview,
  listAppNotifications,
  listStructuredStudentReviews,
  listStudentMessages,
  markStudentNotificationsRead,
  sendStudentMessage,
} from "./reviews.js";
import { AVATARS, SECRET_OBJECTS, getAvatar, getAvatarVisualSpec } from "./profiles.js";
import { renderVisual } from "./ui.js";
import { renderBloom } from "./mascot.js";
import { mountBloomBuddy, publishBuddyNotifications } from "./bloom-buddy.js";

const ACTIVITIES_DATA_URL = new URL("../data/activities.json", import.meta.url);
const MAX_ACTIVE_STUDENTS = 6;
const byId = (id) => document.getElementById(id);
const dashboardStatus = byId("dashboard-status");
const dashboardMessage = byId("dashboard-message");
const app = byId("adult-app");
const signedOut = byId("signed-out");
const signOutButton = byId("sign-out");

let currentSession;
let authUnsubscribe;
let refreshInProgress = false;
let isTeacherAccount = false;
let isApprovedTeacher = false;
let selectedDeskNumber = null;
let activityCatalogCache = null;

mountBloomBuddy();

window.addEventListener("bloompath:open-notification", () => {
  const action = byId("notifications-list")?.querySelector(".notif-item.is-unread button");
  if (action) {
    action.click();
  } else {
    showMessage("There are no unread updates to open.", "gentle");
  }
});

function makeElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function showMessage(text, kind = "gentle") {
  dashboardMessage.textContent = text;
  dashboardMessage.dataset.kind = kind;
}

function reportError(context, error) {
  console.error(context, error);
  showMessage(error.message || "BloomPath could not complete that action. Please try again.");
}

function reportRoleError(message, error) {
  if (error) console.error("Could not verify the saved BloomPath account role.", error);
  app.hidden = true;
  signedOut.hidden = true;
  signOutButton.hidden = false;
  dashboardStatus.textContent = message;
}

function hideDashboard() {
  app.hidden = true;
  signedOut.hidden = false;
  signOutButton.hidden = true;
}

async function getActivityCatalog() {
  if (activityCatalogCache) return activityCatalogCache;
  const res = await fetch(ACTIVITIES_DATA_URL);
  if (!res.ok) throw new Error("The activity catalog could not be loaded.");
  const json = await res.json();
  if (!Array.isArray(json?.activities)) {
    throw new Error("The activity catalog has an unexpected format.");
  }
  activityCatalogCache = [...json.activities].sort(
    (a, b) => (a.sequenceOrder || 0) - (b.sequenceOrder || 0)
  );
  return activityCatalogCache;
}

function populateStudentFormSelects() {
  const avatarSelect = byId("student-avatar");
  if (avatarSelect && avatarSelect.options.length === 0) {
    for (const av of AVATARS) {
      const opt = document.createElement("option");
      opt.value = av.id;
      opt.textContent = av.label;
      avatarSelect.append(opt);
    }
  }
  const secretSelect = byId("student-secret-object");
  if (secretSelect && secretSelect.options.length === 0) {
    for (const item of SECRET_OBJECTS) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = `${item.emoji} ${item.label}`;
      secretSelect.append(opt);
    }
  }
}

function applyDashboardRoleView() {
  byId("classroom-code-panel").hidden = !isTeacherAccount || !isApprovedTeacher;
  byId("classroom-overview-panel").hidden = !isTeacherAccount;
  byId("student-create-panel").hidden = !isTeacherAccount;
  byId("students-section").hidden = isTeacherAccount;
  byId("dashboard-title").textContent = isTeacherAccount ? "Our Classroom" : "Your Child's Learning Journey";
  byId("dashboard-role-intro").textContent = isTeacherAccount
    ? "A happy place to follow each learner's progress, celebrate their stars, and keep in touch with families."
    : "A little window into your child's activities, proud moments, and messages from their teacher.";
  byId("students-heading").textContent = "Your child's learning journey";
  const createButton = byId("create-student-btn");
  if (createButton) createButton.disabled = !isApprovedTeacher;
}

async function loadTeacherState(profile) {
  if (profile.account_role !== "parent" && profile.account_role !== "teacher") {
    throw new Error("BloomPath could not verify this account's saved role. Apply the account-role migration, then have an administrator resolve any older account with no saved role.");
  }

  isTeacherAccount = profile.account_role === "teacher";
  isApprovedTeacher = false;
  applyDashboardRoleView();
  if (!isTeacherAccount) return true;

  let application;
  try {
    application = (await getTeacherApplicationStatus())?.[0];
  } catch (error) {
    console.error("Could not verify the teacher's database access record.", error);
    renderClassroomOverview([], () => {}, currentSession.user.id);
    showMessage(
      "Your teacher account is recognized, but classroom access could not be verified. Apply the pending account-role migration and confirm the teacher access record.",
      "gentle"
    );
    return false;
  }

  if (application?.status !== "approved") {
    renderClassroomOverview([], () => {}, currentSession.user.id);
    showMessage(
      "Your teacher account is recognized, but its Supabase classroom access is not active. Apply the pending account-role migration, then sign in again.",
      "gentle"
    );
    return false;
  }

  isApprovedTeacher = true;
  applyDashboardRoleView();
  return true;
}

async function renderClassroomCodeStatus() {
  if (!isApprovedTeacher) return;
  const statusEl = byId("classroom-code-status");
  try {
    const status = await getTeacherClassroomStatus();
    if (status?.has_code) {
      const dateStr = status.rotated_at ? new Date(status.rotated_at).toLocaleString() : "";
      statusEl.textContent = `Classroom code active (Version ${status.classroom_code_version}${dateStr ? `, updated ${dateStr}` : ""}). Generating a new code rotates the previous code immediately.`;
    } else {
      statusEl.textContent = "No active classroom code yet. Click below to generate one for student login.";
    }
  } catch (error) {
    console.error("Could not load classroom status.", error);
    statusEl.textContent = `Classroom code details could not be loaded: ${error.message || "Please try again."}`;
  }
}

async function renderNotificationsPanel(studentsById, handlers = new Map()) {
  const panel = byId("notifications-panel");
  const list = byId("notifications-list");
  const countEl = byId("notifications-count");
  if (!panel || !list) {
    if (panel) panel.hidden = true;
    publishBuddyNotifications(0);
    return;
  }

  try {
    const notifications = await listAppNotifications();
    const unread = notifications.filter((n) => !n.is_read);
    countEl.textContent = `${unread.length} unread`;
    panel.hidden = notifications.length === 0;
    list.replaceChildren();

    for (const note of notifications) {
      const studentName = studentsById.get(note.student_id)?.name || "Student";
      const dateText = note.created_at ? new Date(note.created_at).toLocaleString() : "";
      const li = makeElement("li", undefined, note.is_read ? "notif-item" : "notif-item is-unread");
      const badge = makeElement("span", note.event_type === "review" ? "Teacher Review" : "New Message", "badge-pill");
      const msgText = makeElement("span", ` ${note.summary} (${studentName}) — ${dateText}`);
      const openButton = makeElement(
        "button",
        note.event_type === "review" ? "Open review" : "Open message",
        "btn secondary"
      );
      openButton.type = "button";
      openButton.addEventListener("click", async () => {
        openButton.disabled = true;
        try {
          const handler = handlers.get(note.student_id);
          if (!handler) throw new Error("This student's details are not available in your dashboard.");
          if (note.event_type === "review") {
            await handler.openReview(note.ref_id);
          } else {
            await handler.openMessage(note.ref_id);
          }
          if (!note.is_read) {
            await markStudentNotificationsRead(note.student_id);
            showMessage("This student's updates were marked as read.", "good");
            await renderNotificationsPanel(studentsById, handlers);
          }
        } catch (error) {
          reportError("Could not open this update.", error);
        } finally {
          openButton.disabled = false;
        }
      });
      li.append(badge, msgText, openButton);
      list.append(li);
    }

    if (unread.length > 0) {
      publishBuddyNotifications(unread.length, unread[0].summary);
    } else {
      publishBuddyNotifications(0);
    }
  } catch (error) {
    console.error("Could not load notifications.", error);
    panel.hidden = false;
    countEl.textContent = "Unavailable";
    list.replaceChildren(makeElement("li", "Updates could not be loaded. Use Refresh to try again."));
    publishBuddyNotifications(0);
    showMessage("Updates could not be loaded. Check your connection and refresh.", "gentle");
  }
}

async function renderApplications() {
  const adminPanel = byId("admin-panel");
  const { data: isAdmin, error: adminError } = await requireSupabase().rpc("is_platform_admin");
  if (adminError) throw adminError;
  adminPanel.hidden = !isAdmin;
  if (!isAdmin) return;

  const applications = await getPendingTeacherApplications();
  const list = byId("teacher-applications");
  list.replaceChildren();
  for (const application of applications) {
    const item = makeElement("li");
    item.append(
      makeElement("strong", application.full_name),
      makeElement("span", ` — ${application.email}`),
      makeElement("span", ` — submitted ${new Date(application.submitted_at).toLocaleDateString()}`)
    );
    for (const decision of ["approved", "rejected"]) {
      const button = makeElement("button", decision === "approved" ? "Approve" : "Reject", "btn secondary");
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await reviewTeacherApplication(application.user_id, decision);
          await renderApplications();
          await loadTeacherState();
          await refreshDashboard();
          showMessage(`Teacher application ${decision}.`, "good");
        } catch (error) {
          reportError("Could not review teacher application.", error);
        } finally {
          button.disabled = false;
        }
      });
      item.append(button);
    }
    list.append(item);
  }
  if (!applications.length) list.append(makeElement("li", "There are no pending applications."));
}

function summarizeSupportSignals(progressRows) {
  const byActivity = new Map();
  for (const row of progressRows) {
    const list = byActivity.get(row.activity_id) || [];
    list.push(row);
    byActivity.set(row.activity_id, list);
  }
  const supportAreas = [];
  for (const [activityId, rows] of byActivity) {
    const latest = rows[0];
    const ratio = latest.total > 0 ? latest.score / latest.total : 1;
    if (rows.length >= 3 || ratio < 0.65) {
      supportAreas.push({ activityId, attempts: rows.length, ratio });
    }
  }
  return { byActivity, supportAreas };
}

function renderClassroomOverview(students, openStudentProfile, teacherId) {
  const panel = byId("classroom-overview-panel");
  const grid = byId("classroom-overview-grid");
  const badge = byId("capacity-badge");
  const createBtn = byId("create-student-btn");
  const capacityNote = byId("create-student-capacity-note");
  const overflowNote = byId("classroom-overflow-note");
  const buddy = byId("classroom-buddy");
  buddy.replaceChildren(
    renderBloom("cheering", 76),
    makeElement("span", "Bloom Buddy says hello!")
  );

  if (!isTeacherAccount) {
    panel.hidden = true;
    return;
  }

  const activeStudents = students.filter((s) => s.is_active);
  const seatedStudents = Array(MAX_ACTIVE_STUDENTS).fill(null);
  const assignedToTeacher = new Set();
  for (const student of activeStudents) {
    const deskNumber = Number(student.desk_number);
    if (
      student.owner_id === teacherId &&
      Number.isInteger(deskNumber) &&
      deskNumber >= 1 &&
      deskNumber <= MAX_ACTIVE_STUDENTS
    ) {
      seatedStudents[deskNumber - 1] = student;
      assignedToTeacher.add(student.id);
    }
  }
  for (const student of activeStudents) {
    if (assignedToTeacher.has(student.id)) continue;
    const availableIndex = seatedStudents.indexOf(null);
    if (availableIndex < 0) break;
    seatedStudents[availableIndex] = student;
  }
  const occupiedDesks = seatedStudents.filter(Boolean).length;
  if (!selectedDeskNumber || seatedStudents[selectedDeskNumber - 1]) {
    const firstEmpty = seatedStudents.indexOf(null);
    selectedDeskNumber = firstEmpty < 0 ? null : firstEmpty + 1;
  }
  badge.textContent = `${occupiedDesks} / ${MAX_ACTIVE_STUDENTS} desks`;
  const atCapacity = occupiedDesks >= MAX_ACTIVE_STUDENTS || activeStudents.length >= MAX_ACTIVE_STUDENTS;
  if (createBtn) createBtn.disabled = atCapacity || !isApprovedTeacher;
  if (capacityNote) {
    capacityNote.textContent = !isApprovedTeacher
      ? "Your teacher account is recognized, but classroom access is not active yet."
      : atCapacity
      ? "All six classroom desks are full. Your saved learners and their progress remain safe."
      : `${occupiedDesks} of 6 desks are filled.`;
  }

  panel.hidden = false;
  grid.replaceChildren();
  for (let index = 0; index < MAX_ACTIVE_STUDENTS; index += 1) {
    const student = seatedStudents[index];
    const desk = makeElement("button", undefined, student ? "classroom-desk is-occupied" : "classroom-desk is-empty");
    desk.type = "button";
    desk.dataset.desk = String(index + 1);
    desk.setAttribute("aria-pressed", String(selectedDeskNumber === index + 1));
    if (selectedDeskNumber === index + 1) desk.classList.add("is-selected");
    if (student) {
      desk.setAttribute("aria-label", `Open ${student.name}'s student profile`);
      const avatar = makeElement("span", undefined, "desk-avatar");
      avatar.append(renderVisual(getAvatarVisualSpec(student.avatar), 68));
      desk.append(
        makeElement("span", `Desk ${index + 1}`, "desk-number"),
        avatar,
        makeElement("span", student.name, "desk-student-name"),
        makeElement("span", "Open profile", "desk-action")
      );
      desk.addEventListener("click", () => openStudentProfile(student.id));
    } else {
      desk.setAttribute("aria-label", `Add a student to desk ${index + 1}`);
      desk.append(
        makeElement("span", `Desk ${index + 1}`, "desk-number"),
        makeElement("span", "+", "desk-plus"),
        makeElement("span", "Add Student", "desk-action")
      );
      desk.addEventListener("click", () => {
        selectedDeskNumber = index + 1;
        for (const otherDesk of grid.querySelectorAll(".classroom-desk")) {
          otherDesk.classList.toggle("is-selected", otherDesk === desk);
          otherDesk.setAttribute("aria-pressed", String(otherDesk === desk));
        }
        if (capacityNote) capacityNote.textContent = `Desk ${index + 1} is selected. Add a learner below to fill this seat.`;
        byId("student-create-panel").scrollIntoView?.({ behavior: "smooth", block: "center" });
        byId("student-name").focus();
      });
    }
    grid.append(desk);
  }

  overflowNote.hidden = activeStudents.length <= MAX_ACTIVE_STUDENTS;
  overflowNote.textContent = activeStudents.length > MAX_ACTIVE_STUDENTS
    ? `${activeStudents.length - MAX_ACTIVE_STUDENTS} previously saved active profile(s) are beyond the six desks. Their records remain preserved.`
    : "";
}

function addOwnedStudentActions(item, student, isOwner) {
  if (!isOwner) return;

  const transferSection = makeElement("details");
  const transferSummary = makeElement("summary", "Transfer ownership");
  transferSection.append(makeElement(
    "p",
    "Linked parent access and student history remain intact when transferring to another approved teacher."
  ));
  const transferForm = document.createElement("form");
  const recipientLabel = makeElement("label", "Receiving Teacher email");
  const recipient = document.createElement("input");
  recipient.type = "email";
  recipient.required = true;
  recipientLabel.append(recipient);
  const transferButton = makeElement("button", "Create transfer code", "btn secondary");
  transferButton.type = "submit";
  const transferResult = makeElement("p");
  transferResult.setAttribute("role", "status");
  const cancelTransferButton = makeElement("button", "Cancel transfer", "btn secondary");
  cancelTransferButton.type = "button";
  cancelTransferButton.hidden = true;
  let transferId;
  cancelTransferButton.addEventListener("click", async () => {
    cancelTransferButton.disabled = true;
    try {
      await cancelOwnershipTransfer(transferId);
      cancelTransferButton.hidden = true;
      transferResult.textContent = "Ownership transfer cancelled.";
    } catch (error) {
      transferResult.textContent = error.message || "Could not cancel transfer.";
      cancelTransferButton.disabled = false;
    }
  });
  transferForm.append(recipientLabel, transferButton, transferResult, cancelTransferButton);
  transferForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    transferButton.disabled = true;
    try {
      const created = await requestOwnershipTransfer({
        studentId: student.id,
        recipientEmail: recipient.value,
      });
      transferId = created.transfer?.transfer_id;
      transferResult.textContent = `Give this single-use code to the receiving Teacher: ${created.code}`;
      cancelTransferButton.hidden = !transferId;
      recipient.value = "";
    } catch (error) {
      transferResult.textContent = error.message || "Could not create a transfer request.";
    } finally {
      transferButton.disabled = false;
    }
  });
  transferSection.append(transferSummary, transferForm);
  item.append(transferSection);
}

async function renderStudentActivity(student, catalog) {
  const detail = makeElement("details", undefined, "panel sub-panel");
  const summary = makeElement("summary", "Detailed Progress Report & Learning Time");
  detail.append(summary);
  const content = makeElement("div", "Open to load detailed progress report…");
  detail.append(content);

  summary.addEventListener("click", async (event) => {
    if (detail.dataset.loaded === "true") return;
    event.preventDefault();
    try {
      const [progress, sessions, questionAttempts] = await Promise.all([
        listStudentProgress(student.id),
        listLearningSessions(student.id),
        listStudentQuestionAttempts(student.id).catch(() => []),
      ]);
      let learningTime;
      try {
        learningTime = await getStudentLearningTimeSummary(student.id);
      } catch (error) {
        console.error("Could not load student learning-time summary.", error);
      }

      content.replaceChildren();

      const completedSet = new Set(progress.map((p) => p.activity_id));
      const { byActivity, supportAreas } = summarizeSupportSignals(progress);

      content.append(
        makeElement(
          "p",
          `Permanent stars earned: ${completedSet.size} of ${catalog.length || 13} • Total attempts saved: ${progress.length}`
        )
      );

      // Completed vs Pending path
      if (catalog.length > 0) {
        const pathTitle = makeElement("h4", "Activity Path (Completed vs Pending)");
        const pathList = makeElement("ul", undefined, "report-path-list");
        for (const act of catalog) {
          const rows = byActivity.get(act.id) || [];
          if (rows.length > 0) {
            const oldest = rows[rows.length - 1];
            const newest = rows[0];
            const latestPct = newest.total > 0 ? Math.round((newest.score / newest.total) * 100) : 100;
            const oldestPct = oldest.total > 0 ? Math.round((oldest.score / oldest.total) * 100) : latestPct;
            const deltaText =
              rows.length > 1 && latestPct !== oldestPct
                ? ` • Improvement: ${oldestPct}% → ${latestPct}%`
                : "";
            pathList.append(
              makeElement(
                "li",
                `★ Step ${act.sequenceOrder}: ${act.title} — Completed (${rows.length} ${rows.length === 1 ? "attempt" : "attempts"}, latest ${newest.score}/${newest.total} (${latestPct}%)${deltaText})`
              )
            );
          } else {
            pathList.append(makeElement("li", `○ Step ${act.sequenceOrder}: ${act.title} — Pending`));
          }
        }
        content.append(pathTitle, pathList);
      }

      // Areas needing gentle support + repeated activities
      const repeated = [...byActivity.entries()].filter(([, rows]) => rows.length > 1);
      if (supportAreas.length > 0 || repeated.length > 0) {
        const supportSection = makeElement("div", undefined, "report-support-box");
        supportSection.append(makeElement("h4", "Support Insights & Repeated Practice"));
        if (supportAreas.length > 0) {
          supportSection.append(
            makeElement(
              "p",
              `Areas needing extra encouragement: ${supportAreas
                .map((s) => `${s.activityId} (${Math.round(s.ratio * 100)}% accuracy, ${s.attempts} attempts)`)
                .join("; ")}`
            )
          );
        }
        if (repeated.length > 0) {
          supportSection.append(
            makeElement(
              "p",
              `Repeated activities: ${repeated.map(([id, r]) => `${id} (${r.length}x)`).join(", ")}`
            )
          );
        }
        content.append(supportSection);
      }

      // Total correct vs incorrect across attempts
      const totalCorrect = progress.reduce((sum, r) => sum + (Number.isInteger(r.correct_answers) ? r.correct_answers : (r.score || 0)), 0);
      const totalIncorrect = progress.reduce((sum, r) => sum + (Number.isInteger(r.incorrect_answers) ? r.incorrect_answers : Math.max(0, (r.total || 0) - (r.score || 0))), 0);
      content.append(
        makeElement("p", `Recorded answers: ${totalCorrect} correct, ${totalIncorrect} incorrect across ${questionAttempts.length || progress.length} saved item logs.`)
      );

      // Learning time summary
      content.append(makeElement("h4", "Learning Time"));
      if (learningTime) {
        content.append(makeElement("p", `Total learning time: ${formatElapsedTime(learningTime.totalSeconds)}`));
        const activityTimes = makeElement("ul");
        for (const activity of learningTime.activities) {
          activityTimes.append(makeElement("li", `${activity.activityId || "Learning"}: ${formatElapsedTime(activity.durationSeconds)}`));
        }
        if (!learningTime.activities.length) activityTimes.append(makeElement("li", "No learning time recorded yet."));
        content.append(activityTimes);
      }

      // Recent attempt timeline
      const history = makeElement("ul");
      for (const row of progress.slice(0, 15)) {
        const scoreText = Number.isInteger(row.score) && Number.isInteger(row.total)
          ? `${row.score}/${row.total}`
          : "score not recorded";
        const diff = row.difficulty ? ` [${row.difficulty}]` : "";
        const starBadge = row.is_first_completion ? " ★ First Star" : " (Replay)";
        const dateText = row.completed_at ? new Date(row.completed_at).toLocaleString() : "date unavailable";
        history.append(
          makeElement("li", `${row.activity_id}${diff} — ${scoreText}${starBadge}; attempt ${row.attempts}; ${dateText}`)
        );
      }
      if (!progress.length) history.append(makeElement("li", "No saved activity results yet."));
      content.append(makeElement("h4", "Recent Attempts"), history);

      const sessionList = makeElement("ul");
      for (const session of sessions.slice(0, 10)) {
        const elapsed = session.duration_seconds ?? estimateSessionSeconds(session.started_at, session.last_seen_at);
        const state = session.ended_at ? "" : " (interrupted)";
        sessionList.append(
          makeElement("li", `${new Date(session.started_at).toLocaleString()} — ${session.activity_id || "learning"}; ${formatElapsedTime(elapsed)}${state}`)
        );
      }
      if (sessions.length) content.append(makeElement("h4", "Recent Sessions"), sessionList);

      detail.dataset.loaded = "true";
      detail.open = true;
    } catch (error) {
      content.textContent = error.message || "Could not load student progress.";
    }
  });

  return detail;
}

function makeStarRating(labelText, name) {
  const fieldset = document.createElement("fieldset");
  fieldset.className = "star-rating";
  fieldset.append(makeElement("legend", labelText));
  const options = makeElement("div", undefined, "star-rating-options");
  for (let value = 0; value <= 5; value += 1) {
    const label = makeElement(
      "label",
      undefined,
      value === 0 ? "star-rating-option star-rating-unrated" : "star-rating-option"
    );
    const input = document.createElement("input");
    input.type = "radio";
    input.name = name;
    input.value = String(value);
    input.checked = value === 0;
    input.setAttribute(
      "aria-label",
      value === 0 ? "Not rated" : `${value} ${value === 1 ? "star" : "stars"}`
    );
    const symbol = makeElement("span", value === 0 ? "Not rated" : "★", "star-rating-symbol");
    if (value > 0) symbol.setAttribute("aria-hidden", "true");
    label.append(input, symbol);
    input.addEventListener("change", () => {
      for (const option of options.querySelectorAll(".star-rating-option")) {
        const optionInput = option.querySelector("input");
        option.classList.toggle(
          "is-selected",
          Number(optionInput.value) > 0 && Number(optionInput.value) <= value
        );
      }
    });
    options.append(label);
  }
  fieldset.append(options);
  return {
    fieldset,
    value: () => options.querySelector("input:checked")?.value || "",
  };
}

function makeStructuredReviewForm(studentId) {
  const form = document.createElement("form");
  form.className = "structured-review-form";

  const typeLabel = makeElement("label", "Review type");
  const type = document.createElement("select");
  for (const [value, label] of [
    ["review", "Structured Progress Review"],
    ["observation", "Classroom Observation"],
    ["feedback", "Parent Feedback Note"],
  ]) {
    const option = makeElement("option", label);
    option.value = value;
    type.append(option);
  }
  typeLabel.append(type);

  const ratingsGrid = makeElement("div", undefined, "ratings-grid");
  const rAttention = makeStarRating("Attention", `review-${studentId}-attention`);
  const rMemory = makeStarRating("Memory", `review-${studentId}-memory`);
  const rCommunication = makeStarRating("Communication", `review-${studentId}-communication`);
  const rIndependence = makeStarRating("Independence", `review-${studentId}-independence`);
  const rCompletion = makeStarRating("Task Completion", `review-${studentId}-task-completion`);
  ratingsGrid.append(
    rAttention.fieldset,
    rMemory.fieldset,
    rCommunication.fieldset,
    rIndependence.fieldset,
    rCompletion.fieldset
  );

  const makeBox = (labelText, placeholder = "") => {
    const lbl = makeElement("label", labelText);
    const ta = document.createElement("textarea");
    ta.rows = 2;
    ta.maxLength = 1500;
    if (placeholder) ta.placeholder = placeholder;
    lbl.append(ta);
    return { lbl, ta };
  };

  const sStrengths = makeBox("Strengths", "What is the learner doing well?");
  const sImprove = makeBox("Areas for improvement", "Skills to gently nurture next");
  const sDifficulties = makeBox("Observed difficulties", "Any specific steps or concepts that felt challenging");
  const sObservations = makeBox("Classroom observations", "Overall summary notes");
  const sSuggestions = makeBox("Suggestions for parents", "Helpful home practice tips");

  const status = makeElement("p");
  status.setAttribute("role", "status");
  const save = makeElement("button", "Save permanent teacher review", "btn");
  save.type = "submit";

  form.append(
    typeLabel,
    ratingsGrid,
    sStrengths.lbl,
    sImprove.lbl,
    sDifficulties.lbl,
    sObservations.lbl,
    sSuggestions.lbl,
    status,
    save
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const writtenReview = [
      sStrengths.ta,
      sImprove.ta,
      sDifficulties.ta,
      sObservations.ta,
      sSuggestions.ta,
    ].some((field) => field.value.trim());
    if (!writtenReview) {
      status.textContent = "Write at least one note before saving this review.";
      return;
    }
    status.textContent = "";
    save.disabled = true;
    try {
      await createStructuredStudentReview({
        studentId,
        reviewType: type.value,
        content: sObservations.ta.value || sStrengths.ta.value,
        ratings: {
          attention: rAttention.value(),
          memory: rMemory.value(),
          communication: rCommunication.value(),
          independence: rIndependence.value(),
          task_completion: rCompletion.value(),
        },
        sections: {
          strengths: sStrengths.ta.value,
          areas_for_improvement: sImprove.ta.value,
          observed_difficulties: sDifficulties.ta.value,
          classroom_observations: sObservations.ta.value,
          parent_suggestions: sSuggestions.ta.value,
        },
      });
      await refreshDashboard();
      showMessage("Permanent structured teacher review saved (parents notified).", "good");
    } catch (error) {
      reportError("Could not save teacher review.", error);
    } finally {
      save.disabled = false;
    }
  });

  return form;
}

async function renderStudentReviews(student, canManage, onReplyToReview) {
  const detail = makeElement("details", undefined, "panel sub-panel");
  const summary = makeElement("summary", "Teacher Reviews & Feedback (Permanent Record)");
  detail.append(summary);
  const content = makeElement(
    "div",
    canManage ? "Open to read or add teacher reviews…" : "Open to read teacher reviews…"
  );
  detail.append(content);

  async function loadReviews() {
    if (detail.dataset.loaded === "true") return;
    const reviews = await listStructuredStudentReviews(student.id);
    content.replaceChildren();
    if (canManage) {
      const create = makeElement("details");
      create.append(
        makeElement("summary", "Write a new permanent structured review"),
        makeStructuredReviewForm(student.id)
      );
      content.append(create);
    }

    const list = makeElement("ul", undefined, "reviews-list");
    for (const review of reviews) {
      const item = makeElement("li", undefined, "review-card");
      item.dataset.reviewId = review.id;
      item.tabIndex = -1;
      const date = review.created_at ? new Date(review.created_at).toLocaleDateString() : "Date unavailable";
      const author = review.teacher_name_snapshot ? ` — ${review.teacher_name_snapshot}` : "";
      item.append(
        makeElement("h4", `${review.review_type[0].toUpperCase()}${review.review_type.slice(1)} — ${date}${author}`)
      );

      const ratingPairs = [
        ["Attention", review.rating_attention],
        ["Memory", review.rating_memory],
        ["Communication", review.rating_communication],
        ["Independence", review.rating_independence],
        ["Task Completion", review.rating_task_completion],
      ].filter(([, val]) => Number.isInteger(val));

      if (ratingPairs.length > 0) {
        const ratingRow = makeElement("div", undefined, "review-ratings-row");
        for (const [label, val] of ratingPairs) {
          ratingRow.append(
            makeElement("span", `${label}: ${"★".repeat(val)}${"☆".repeat(5 - val)} (${val}/5)`, "badge-pill")
          );
        }
        item.append(ratingRow);
      }

      if (review.content) item.append(makeElement("p", review.content));
      for (const [heading, value] of [
        ["Strengths", review.strengths],
        ["Areas for improvement", review.areas_for_improvement],
        ["Observed difficulties", review.observed_difficulties],
        ["Classroom observations", review.classroom_observations],
        ["Suggestions for parents", review.parent_suggestions],
      ]) {
        if (value) {
          const p = makeElement("p");
          p.append(makeElement("strong", `${heading}: `), document.createTextNode(value));
          item.append(p);
        }
      }

      if (student.is_active && typeof onReplyToReview === "function") {
        const replyBtn = makeElement("button", "Reply to this review", "btn secondary");
        replyBtn.type = "button";
        replyBtn.addEventListener("click", () => onReplyToReview(review));
        item.append(replyBtn);
      }
      list.append(item);
    }

    if (!reviews.length) list.append(makeElement("li", "No teacher reviews or observations yet."));
    content.append(list);
    detail.dataset.loaded = "true";
    detail.open = true;
  }

  summary.addEventListener("click", async (event) => {
    if (detail.dataset.loaded === "true") return;
    event.preventDefault();
    try {
      await loadReviews();
    } catch (error) {
      content.textContent = error.message || "Could not load teacher feedback.";
    }
  });

  return {
    element: detail,
    load: loadReviews,
    openReview: async (reviewId) => {
      await loadReviews();
      detail.open = true;
      const review = [...content.querySelectorAll(".review-card")]
        .find((item) => item.dataset.reviewId === reviewId);
      if (!review) throw new Error("This review is no longer available.");
      review.focus();
    },
  };
}

function renderStudentMessagesSection(student) {
  const parentMode = !isTeacherAccount;
  const detail = makeElement("details", undefined, parentMode ? "parent-conversation" : "panel sub-panel");
  const container = parentMode ? makeElement("section", undefined, "parent-chat") : detail;
  const summary = makeElement("summary", parentMode ? "Conversation with Teacher" : "Parent & Teacher Messages");
  detail.append(summary);
  const content = makeElement(
    "div",
    student.is_active ? "Open to view or send messages…" : "Open to view previous messages…"
  );
  detail.append(content);

  let selectedReviewId = null;
  let replyBanner = null;
  let messageInput = null;

  if (parentMode) {
    if (student.is_active) {
      const messageTeacher = makeElement("button", "Message Teacher", "btn parent-message-teacher");
      messageTeacher.type = "button";
      messageTeacher.addEventListener("click", async () => {
        detail.open = true;
        try {
          if (detail.dataset.loaded !== "true") await loadThread();
          messageInput?.focus();
        } catch (error) {
          content.textContent = error.message || "Could not load your conversation.";
        }
      });
      container.append(messageTeacher);
    }
    container.append(detail);
  }

  async function loadThread() {
    const messages = await listStudentMessages(student.id);
    content.replaceChildren();

    const list = makeElement("ul", undefined, "message-thread");
    for (const msg of messages) {
      const li = makeElement("li", undefined, `message-bubble role-${msg.sender_role}`);
      li.dataset.messageId = msg.id;
      li.tabIndex = -1;
      const meta = makeElement(
        "p",
        `${msg.sender_name_snapshot} (${msg.sender_role}) • ${new Date(msg.created_at).toLocaleString()}`,
        "message-meta"
      );
      li.append(meta);
      if (msg.review_id) {
        li.append(makeElement("p", "↳ Reply to a Teacher Review", "badge-pill"));
      }
      li.append(makeElement("p", msg.body, "message-body"));
      list.append(li);
    }
    if (messages.length === 0) {
      list.append(makeElement(
        "li",
        student.is_active
          ? "No messages yet. Start a gentle conversation below."
          : "No previous messages are available."
      ));
    }
    content.append(list);

    if (student.is_active) {
      const form = document.createElement("form");
      form.className = "message-compose-form";
      replyBanner = makeElement("p", "", "hint-text");
      replyBanner.hidden = !selectedReviewId;
      if (selectedReviewId) {
        replyBanner.textContent = "Replying directly to the selected teacher review.";
      }

      const lbl = makeElement("label", parentMode ? "Your message to the teacher" : "Send a message");
      messageInput = document.createElement("textarea");
      messageInput.rows = 3;
      messageInput.maxLength = 2000;
      messageInput.required = true;
      messageInput.placeholder = "Write an update, question, or reply...";
      lbl.append(messageInput);

      const sendBtn = makeElement("button", "Send message", "btn");
      sendBtn.type = "submit";
      form.append(replyBanner, lbl, sendBtn);

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        sendBtn.disabled = true;
        try {
          await sendStudentMessage({
            studentId: student.id,
            body: messageInput.value,
            reviewId: selectedReviewId,
          });
          selectedReviewId = null;
          await loadThread();
          showMessage("Message sent.", "good");
        } catch (error) {
          reportError("Could not send message.", error);
        } finally {
          sendBtn.disabled = false;
        }
      });

      content.append(form);
    }
    detail.dataset.loaded = "true";
    detail.open = true;
  }

  summary.addEventListener("click", async (event) => {
    if (detail.dataset.loaded === "true") return;
    event.preventDefault();
    try {
      await loadThread();
    } catch (error) {
      content.textContent = error.message || "Could not load messages.";
    }
  });

  return {
    element: container,
    focusReplyForReview: async (review) => {
      selectedReviewId = review.id;
      if (detail.dataset.loaded !== "true") {
        await loadThread();
      } else {
        detail.open = true;
        if (replyBanner) {
          replyBanner.textContent = `Replying to ${review.review_type} from ${new Date(review.created_at).toLocaleDateString()}.`;
          replyBanner.hidden = false;
        }
      }
      messageInput?.focus();
    },
    openMessage: async (messageId) => {
      if (detail.dataset.loaded !== "true") await loadThread();
      detail.open = true;
      const message = [...content.querySelectorAll("[data-message-id]")]
        .find((item) => item.dataset.messageId === messageId);
      if (!message) throw new Error("This message is no longer available.");
      message.focus();
    },
  };
}

async function renderParentJourney(student, catalog) {
  const progress = await listStudentProgress(student.id);
  const completedIds = new Set(progress.map((row) => row.activity_id));
  const starIds = new Set(
    progress.filter((row) => row.is_first_completion).map((row) => row.activity_id)
  );
  const latestByActivity = new Map();
  for (const row of progress) {
    if (!latestByActivity.has(row.activity_id)) latestByActivity.set(row.activity_id, row);
  }

  const journey = makeElement("section", undefined, "parent-journey");
  const totalActivities = catalog.length;
  const percent = totalActivities
    ? Math.round((completedIds.size / totalActivities) * 100)
    : 0;
  const summary = makeElement("div", undefined, "journey-summary");
  summary.append(
    makeElement("p", `${completedIds.size} of ${totalActivities} activities completed`, "journey-count"),
    makeElement("p", `${starIds.size} ${starIds.size === 1 ? "star" : "stars"} earned`, "journey-stars"),
    makeElement("progress", undefined, "journey-progress")
  );
  const progressBar = summary.querySelector("progress");
  progressBar.max = Math.max(totalActivities, 1);
  progressBar.value = completedIds.size;
  progressBar.setAttribute("aria-label", `${percent}% of activities completed`);
  journey.append(summary);

  const encouragement = !student.is_active
    ? `${student.name}'s saved activities and earned stars are preserved.`
    : starIds.size
      ? `Bloom Buddy is cheering ${student.name} on — what a lovely growing garden!`
      : `${student.name}'s learning journey is ready for its first adventure.`;
  journey.append(makeElement("p", encouragement, "journey-encouragement"));

  const activityGrid = makeElement("div", undefined, "parent-activity-grid");
  for (const activity of catalog) {
    const activityRows = progress.filter((row) => row.activity_id === activity.id);
    const latest = latestByActivity.get(activity.id);
    const isComplete = completedIds.has(activity.id);
    const card = makeElement(
      "article",
      undefined,
      `parent-activity-card ${activity.category || ""}${isComplete ? " is-complete" : ""}`
    );
    card.append(
      makeElement("span", isComplete ? "★" : "✿", "activity-flower"),
      makeElement("h4", activity.title),
      makeElement("p", isComplete ? "Activity completed" : student.is_active ? "Ready to explore" : "Not completed"),
      makeElement("p", `${starIds.has(activity.id) ? "★ 1 star earned" : "☆ No star yet"}`, "activity-star-count")
    );
    if (activityRows.length && latest && Number.isInteger(latest.score) && Number.isInteger(latest.total)) {
      card.append(makeElement("p", `Latest try: ${latest.score} of ${latest.total}`));
    }
    activityGrid.append(card);
  }
  journey.append(makeElement("h3", "Activity-by-activity progress"), activityGrid);

  const recent = progress.filter((row) => row.is_first_completion).slice(0, 3);
  const recentList = makeElement("ul", undefined, "recent-learning-list");
  for (const row of recent) {
    const activity = catalog.find((entry) => entry.id === row.activity_id);
    recentList.append(
      makeElement(
        "li",
        `★ ${activity?.title || row.activity_id} — ${row.completed_at ? new Date(row.completed_at).toLocaleDateString() : "completed"}`
      )
    );
  }
  if (!recent.length) {
    recentList.append(makeElement(
      "li",
      student.is_active
        ? "Completed activities will bloom here as your child learns."
        : "No activities were completed before this profile was archived."
    ));
  }
  journey.append(makeElement("h3", "Recently completed"), recentList);

  const achievements = makeElement("section", undefined, "parent-achievements");
  achievements.append(makeElement("h3", "Stars and achievements"));
  if (!starIds.size) {
    achievements.append(makeElement(
      "p",
      student.is_active
        ? "Every first activity completion earns a star. Your child's first is waiting!"
        : "No activity stars were recorded before this profile was archived."
    ));
  } else {
    achievements.append(
      makeElement(
        "p",
        starIds.size >= 10
          ? `${starIds.size} activity stars collected — a wonderful learning garden!`
          : starIds.size >= 5
            ? `${starIds.size} activity stars collected — the garden is growing!`
            : `${starIds.size} activity ${starIds.size === 1 ? "star" : "stars"} collected — a lovely start!`
      )
    );
  }
  journey.append(achievements);
  return journey;
}

async function renderStudents() {
  const profileDialog = byId("student-profile-dialog");
  if (profileDialog.open && typeof profileDialog.close === "function") profileDialog.close();
  const [accessibleStudents, catalog] = await Promise.all([
    listAccessibleStudents(),
    getActivityCatalog(),
  ]);
  const students = isTeacherAccount
    ? accessibleStudents.filter((student) => student.owner_id === currentSession.user.id)
    : accessibleStudents;
  const studentsById = new Map(students.map((s) => [s.id, s]));
  const notificationHandlers = new Map();
  const list = byId("students-list");
  list.replaceChildren();

  byId("student-create-panel").hidden = !isTeacherAccount;
  if (!students.length) {
    list.append(makeElement(
      "p",
      isTeacherAccount
        ? "Your first classroom desk is ready. Choose Add Student to begin."
        : "No child profiles are linked to this account yet."
    ));
    if (isTeacherAccount) {
      byId("students-section").hidden = true;
      await Promise.all([
        renderClassroomCodeStatus(),
        renderClassroomOverview(students, () => {}, currentSession.user.id),
      ]);
    } else {
      byId("students-section").hidden = false;
      byId("classroom-overview-panel").hidden = true;
    }
    await renderNotificationsPanel(studentsById, notificationHandlers);
    return;
  }

  if (!isTeacherAccount) {
    byId("students-section").hidden = false;
    byId("classroom-overview-panel").hidden = true;
    byId("classroom-code-panel").hidden = true;
    for (const student of students) {
      const card = makeElement("article", undefined, "panel parent-child-card");
      const header = makeElement("div", undefined, "parent-child-header");
      const avatar = makeElement("span", undefined, "profile-pic parent-child-avatar");
      avatar.append(renderVisual(getAvatarVisualSpec(student.avatar), 84));
      header.append(
        avatar,
        makeElement("div", undefined, "parent-child-title")
      );
      header.lastChild.append(
        makeElement("p", student.is_active ? "Your learner" : "Archived learner", "parent-kicker"),
        makeElement("h3", student.name),
        makeElement(
          "p",
          student.is_active ? "Every little step helps the garden grow." : "Saved learning history remains available.",
          "hint-text"
        )
      );
      if (!student.is_active) {
        card.append(makeElement("p", "This profile is archived. Historical progress, reviews, and messages are read-only.", "notice"));
      }
      card.append(header, await renderParentJourney(student, catalog));
      const messages = renderStudentMessagesSection(student);
      const reviews = await renderStudentReviews(student, false, messages.focusReplyForReview);
      await reviews.load();
      const communicationHeading = makeElement("div", undefined, "parent-communication-heading");
      communicationHeading.append(
        renderBloom("happy", 56),
        makeElement("h3", "Bloom Buddy Communication")
      );
      card.append(
        communicationHeading,
        reviews.element,
        messages.element
      );
      notificationHandlers.set(student.id, {
        openReview: reviews.openReview,
        openMessage: messages.openMessage,
      });
      list.append(card);
    }
    await renderNotificationsPanel(studentsById, notificationHandlers);
    return;
  }

  await renderClassroomCodeStatus();
  byId("students-section").hidden = true;
  const profileCards = new Map();
  const profileContent = byId("student-profile-content");
  const profileDialogTitle = byId("student-profile-dialog-title");
  const openStudentProfile = (studentId) => {
    const student = students.find((entry) => entry.id === studentId);
    const profile = profileCards.get(studentId);
    if (!student || !profile) throw new Error("This student profile is not available.");
    profileDialogTitle.textContent = `${student.name}'s learner profile`;
    profileContent.replaceChildren(profile);
    if (typeof profileDialog.showModal === "function") profileDialog.showModal();
    else profileDialog.setAttribute("open", "");
  };
  renderClassroomOverview(students, openStudentProfile, currentSession.user.id);
  byId("classroom-overflow-note").replaceChildren();
  byId("archived-students-list").replaceChildren();
  byId("archived-students-panel").hidden = true;
  const activeBeyondDesks = students.filter((student) => student.is_active).slice(MAX_ACTIVE_STUDENTS);
  if (activeBeyondDesks.length) {
    const section = makeElement("details", undefined, "classroom-overflow-list");
    section.append(makeElement("summary", "Previously saved active profiles"));
    for (const student of activeBeyondDesks) {
      const button = makeElement("button", student.name, "btn secondary");
      button.type = "button";
      button.addEventListener("click", () => openStudentProfile(student.id));
      section.append(button);
    }
    byId("classroom-overflow-note").append(section);
  }
  byId("classroom-overflow-note").hidden = !activeBeyondDesks.length;

  for (const student of students) {
    const item = makeElement("article", undefined, "panel student-detail-card");
    const header = makeElement("div", undefined, "student-card-header");
    const avatarWrap = makeElement("span", undefined, "profile-pic");
    avatarWrap.append(renderVisual(getAvatarVisualSpec(student.avatar), 60));

    const titleWrap = makeElement("div");
    titleWrap.append(
      makeElement("h3", student.name),
      makeElement(
        "p",
        `Character: ${getAvatar(student.avatar).label} • Level: ${(student.difficulty || "medium").toUpperCase()}`,
        "hint-text"
      )
    );
    header.append(avatarWrap, titleWrap);
    item.append(header);

    if (!student.is_active) item.append(makeElement("p", "Archived student profile (history preserved).", "notice"));
    if (student.is_active && isApprovedTeacher) {
      const play = makeElement("a", "Start assisted practice on this device", "btn secondary");
      play.href = "activities.html";
      play.addEventListener("click", async (event) => {
        event.preventDefault();
        play.setAttribute("aria-disabled", "true");
        try {
          await beginStudentPractice(student);
          window.location.href = play.href;
        } catch (error) {
          reportError("Could not select learner.", error);
        } finally {
          play.removeAttribute("aria-disabled");
        }
      });
      item.append(play);
    }

    const isOwner = student.owner_id === currentSession.user.id;
    const canManage = isApprovedTeacher && isOwner;

    if (canManage && student.is_active) {
      const settingsPanel = makeElement("details", undefined, "sub-panel");
      settingsPanel.append(makeElement("summary", "Student Settings (Avatar, Secret Picture & Difficulty)"));

      const form = document.createElement("form");
      const nameLabel = makeElement("label", "Name or nickname");
      const nameInput = document.createElement("input");
      nameInput.value = student.name;
      nameInput.maxLength = 100;
      nameInput.required = true;
      nameLabel.append(nameInput);

      const avatarLabel = makeElement("label", "Character avatar");
      const avatarSelect = document.createElement("select");
      for (const av of AVATARS) {
        const opt = makeElement("option", av.label);
        opt.value = av.id;
        if (av.id === student.avatar) opt.selected = true;
        avatarSelect.append(opt);
      }
      avatarLabel.append(avatarSelect);

      const difficultyLabel = makeElement("label", "Activity difficulty level");
      const difficultySelect = document.createElement("select");
      for (const lvl of ["easy", "medium", "hard"]) {
        const opt = makeElement("option", `${lvl[0].toUpperCase()}${lvl.slice(1)}`);
        opt.value = lvl;
        if (lvl === (student.difficulty || "medium")) opt.selected = true;
        difficultySelect.append(opt);
      }
      difficultyLabel.append(difficultySelect);

      const secretLabel = makeElement("label", "Secret picture for classroom login (optional update)");
      const secretSelect = document.createElement("select");
      const keepOpt = makeElement("option", "Keep current secret picture");
      keepOpt.value = "";
      secretSelect.append(keepOpt);
      for (const obj of SECRET_OBJECTS) {
        const opt = makeElement("option", `${obj.emoji} ${obj.label}`);
        opt.value = obj.id;
        secretSelect.append(opt);
      }
      secretLabel.append(secretSelect);

      const timeLimitLabel = makeElement("label", "Daily learning time limit");
      const timeLimitSelect = document.createElement("select");
      const noLimitOption = makeElement("option", "No limit");
      noLimitOption.value = "";
      timeLimitSelect.append(noLimitOption);
      for (const minutes of [15, 30, 45, 60, 90, 120]) {
        const option = makeElement("option", `${minutes} minutes`);
        option.value = String(minutes);
        timeLimitSelect.append(option);
      }
      timeLimitSelect.value = student.daily_time_limit_minutes == null
        ? ""
        : String(student.daily_time_limit_minutes);
      timeLimitLabel.append(timeLimitSelect);

      const saveBtn = makeElement("button", "Save student settings", "btn secondary");
      saveBtn.type = "submit";
      form.append(
        nameLabel,
        avatarLabel,
        difficultyLabel,
        secretLabel,
        timeLimitLabel,
        makeElement("p", "Learning time resets daily at midnight UTC.", "hint-text"),
        saveBtn
      );

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        saveBtn.disabled = true;
        try {
          await updateStudent({ studentId: student.id, name: nameInput.value, avatar: avatarSelect.value });
          if (difficultySelect.value !== (student.difficulty || "easy")) {
            await setStudentDifficulty({ studentId: student.id, difficulty: difficultySelect.value });
          }
          if (secretSelect.value) {
            await setStudentSecretObject({ studentId: student.id, secretObject: secretSelect.value });
          }
          const currentLimit = student.daily_time_limit_minutes == null
            ? ""
            : String(student.daily_time_limit_minutes);
          if (timeLimitSelect.value !== currentLimit) {
            await setStudentDailyTimeLimit({
              studentId: student.id,
              minutes: timeLimitSelect.value === "" ? null : Number(timeLimitSelect.value),
            });
          }
          showMessage(`Saved updates for ${nameInput.value}.`, "good");
          await refreshDashboard();
        } catch (error) {
          reportError("Could not update student settings.", error);
        } finally {
          saveBtn.disabled = false;
        }
      });

      settingsPanel.append(form);
      item.append(settingsPanel);
    }

    if (canManage) {
      addOwnedStudentActions(item, student, isOwner);
      if (student.is_active) {
        const parentPanel = makeElement("details", undefined, "sub-panel");
        parentPanel.append(
          makeElement("summary", "Create a parent account"),
          makeElement("p", "No email will be sent. Share the email and password directly with the parent.")
        );
        const parentForm = document.createElement("form");
        const emailLabel = makeElement("label", "Parent email address");
        const emailInput = document.createElement("input");
        emailInput.type = "email";
        emailInput.maxLength = 254;
        emailInput.autocomplete = "email";
        emailInput.required = true;
        emailLabel.append(emailInput);

        const passwordLabel = makeElement("label", "Temporary parent password (at least 10 characters)");
        const passwordInput = document.createElement("input");
        passwordInput.type = "password";
        passwordInput.minLength = 10;
        passwordInput.maxLength = 128;
        passwordInput.autocomplete = "new-password";
        passwordInput.required = true;
        passwordLabel.append(passwordInput);

        const createParentButton = makeElement("button", "Create and link parent account", "btn secondary");
        createParentButton.type = "submit";
        parentForm.append(emailLabel, passwordLabel, createParentButton);
        parentForm.addEventListener("submit", async (event) => {
          event.preventDefault();
          createParentButton.disabled = true;
          try {
            await createParentAccount({
              studentId: student.id,
              email: emailInput.value,
              password: passwordInput.value,
            });
            parentForm.reset();
            await refreshDashboard();
            showMessage(`Parent account created and linked to ${student.name}. Share the login details directly.`, "good");
          } catch (error) {
            reportError("Could not create and link the parent account.", error);
          } finally {
            createParentButton.disabled = false;
          }
        });
        parentPanel.append(parentForm);
        item.append(parentPanel);
      }

      if (student.is_active) {
        const archive = makeElement("button", "Archive student", "btn secondary");
        archive.type = "button";
        archive.addEventListener("click", async () => {
          if (!window.confirm(`Archive ${student.name}? Their learning history and reviews will remain preserved.`)) return;
          archive.disabled = true;
          try {
            await archiveStudent(student.id);
            await refreshDashboard();
            showMessage("Student archived; saved progress and reviews were retained.", "good");
          } catch (error) {
            reportError("Could not archive student.", error);
            archive.disabled = false;
          }
        });
        item.append(archive);
      } else {
        const restore = makeElement("button", "Restore student", "btn secondary");
        restore.type = "button";
        restore.addEventListener("click", async () => {
          restore.disabled = true;
          try {
            await restoreStudent(student.id);
            await refreshDashboard();
            showMessage("Student profile restored.", "good");
          } catch (error) {
            reportError("Could not restore student.", error);
            restore.disabled = false;
          }
        });
        item.append(restore);
      }

      if (isOwner) {
        const connections = await listStudentAccess(student.id);
        const accessList = makeElement("ul");
        for (const access of connections) {
          const row = makeElement("li", `${access.access_role} access — account ${access.adult_id}`);
          const remove = makeElement("button", "Remove access", "btn secondary");
          remove.type = "button";
          remove.addEventListener("click", async () => {
            remove.disabled = true;
            try {
              await removeStudentAccess(student.id, access.adult_id);
              await refreshDashboard();
              showMessage("Student access removed.", "good");
            } catch (error) {
              reportError("Could not remove student access.", error);
              remove.disabled = false;
            }
          });
          row.append(remove);
          accessList.append(row);
        }
        item.append(makeElement("h4", "Linked Parents and Co-Teachers"), accessList);
      }
    }

    const msgComponent = renderStudentMessagesSection(student);
    const reviewsComponent = await renderStudentReviews(student, canManage, msgComponent.focusReplyForReview);
    item.append(await renderStudentActivity(student, catalog));
    item.append(reviewsComponent.element);
    item.append(msgComponent.element);
    notificationHandlers.set(student.id, {
      openReview: reviewsComponent.openReview,
      openMessage: msgComponent.openMessage,
    });
    profileCards.set(student.id, item);
    if (!student.is_active) {
      const archivedPanel = byId("archived-students-panel");
      const archivedButton = makeElement("button", `${student.name} — view saved profile`, "btn secondary");
      archivedButton.type = "button";
      archivedButton.addEventListener("click", () => openStudentProfile(student.id));
      byId("archived-students-list").append(archivedButton);
      archivedPanel.hidden = false;
    }
  }

  byId("close-student-profile").onclick = () => {
    if (typeof profileDialog.close === "function") profileDialog.close();
    else profileDialog.removeAttribute("open");
  };
  await renderNotificationsPanel(studentsById, notificationHandlers);
}

async function refreshDashboard() {
  if (!currentSession || refreshInProgress) return;
  refreshInProgress = true;
  try {
    await renderStudents();
  } finally {
    refreshInProgress = false;
  }
}

async function showSession(session) {
  currentSession = session;
  if (!session) {
    hideDashboard();
    dashboardStatus.textContent = "Sign in to open your Parent or Teacher dashboard.";
    return;
  }

  populateStudentFormSelects();
  signedOut.hidden = true;
  app.hidden = false;
  signOutButton.hidden = false;
  dashboardStatus.textContent = "Welcome back. Your BloomPath space is ready.";
  byId("account-email").textContent = session.user.email || "BloomPath account";

  try {
    let profile;
    try {
      profile = await getMyProfile();
    } catch (error) {
      reportRoleError(
        "You are signed in, but BloomPath could not read your saved account role. Apply migration 20261204010000_persist_account_roles.sql and try again.",
        error
      );
      return;
    }
    byId("profile-full-name").value = profile.full_name;
    try {
      if (!(await loadTeacherState(profile))) return;
    } catch (error) {
      reportRoleError(error.message, error);
      return;
    }
    await renderApplications();
    await refreshDashboard();
  } catch (error) {
    reportError("Could not load your dashboard.", error);
  }
}

byId("rotate-classroom-code-btn")?.addEventListener("click", async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    const newCode = await rotateTeacherClassroomCode();
    const display = byId("classroom-code-display");
    display.textContent = `New classroom code: ${newCode} (Save or write this down now; rotating again replaces it.)`;
    display.hidden = false;
    await renderClassroomCodeStatus();
    showMessage("New classroom login code generated.", "good");
  } catch (error) {
    reportError("Could not generate classroom code.", error);
  } finally {
    btn.disabled = false;
  }
});

byId("mark-all-read-btn")?.addEventListener("click", async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    await markStudentNotificationsRead(null);
    await refreshDashboard();
    showMessage("All notifications marked as read.", "good");
  } catch (error) {
    reportError("Could not update notifications.", error);
  } finally {
    btn.disabled = false;
  }
});

byId("refresh-notifications-btn")?.addEventListener("click", async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    await refreshDashboard();
  } catch (error) {
    reportError("Could not refresh updates.", error);
  } finally {
    btn.disabled = false;
  }
});

byId("profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await updateMyProfile(byId("profile-full-name").value);
    showMessage("Display name saved.", "good");
  } catch (error) {
    reportError("Could not save your profile.", error);
  } finally {
    button.disabled = false;
  }
});

byId("create-student-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  let studentCreated = false;
  try {
    const created = await createStudent({
      name: byId("student-name").value,
      avatar: byId("student-avatar").value,
      deskNumber: selectedDeskNumber,
      secretObject: byId("student-secret-object").value,
      difficulty: byId("student-difficulty").value,
    });
    studentCreated = true;
    if (!created?.id) throw new Error("The new learner's profile could not be confirmed.");
    event.currentTarget.reset();
    selectedDeskNumber = null;
    await refreshDashboard();
    showMessage("Student profile created with secret picture and difficulty level.", "good");
  } catch (error) {
    if (studentCreated) {
      try {
        await refreshDashboard();
      } catch (refreshError) {
        console.error("Could not refresh the classroom after creating a student.", refreshError);
      }
    }
    reportError("Could not finish adding this student.", error);
  } finally {
    button.disabled = false;
  }
});

byId("ownership-recovery-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  if (!window.confirm("Transfer Student ownership to the receiving Teacher?")) return;
  button.disabled = true;
  try {
    await recoverStudentOwnership({
      studentId: byId("recovery-student-id").value.trim(),
      newOwnerId: byId("recovery-owner-id").value.trim(),
      reason: byId("recovery-reason").value,
    });
    event.currentTarget.reset();
    showMessage("Student ownership was recovered and recorded.", "good");
  } catch (error) {
    reportError("Could not recover student ownership.", error);
  } finally {
    button.disabled = false;
  }
});

signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try {
    await signOut();
    await showSession(null);
  } catch (error) {
    reportError("Could not sign out.", error);
  } finally {
    signOutButton.disabled = false;
  }
});

byId("delete-account").addEventListener("click", async (event) => {
  if (!window.confirm("Permanently delete this account? This cannot be undone.")) return;
  event.currentTarget.disabled = true;
  try {
    await deleteAdultAccount(byId("delete-account-password").value);
    window.location.href = "login.html";
  } catch (error) {
    reportError("Could not delete the account.", error);
  } finally {
    event.currentTarget.disabled = false;
  }
});

try {
  const session = await getSession();
  await showSession(session);
  authUnsubscribe = onAuthStateChange((nextSession) => {
    showSession(nextSession).catch((error) => reportError("Could not refresh account state.", error));
  });
} catch (error) {
  dashboardStatus.textContent = error.message || "Parent and Teacher account services are not configured.";
  hideDashboard();
}

window.addEventListener("pagehide", () => authUnsubscribe?.());
