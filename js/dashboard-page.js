import {
  deleteAdultAccount,
  ensureMyProfile,
  getMyProfile,
  getSession,
  onAuthStateChange,
  signOut,
  updateMyProfile,
} from "./auth.js";
import {
  archiveStudent,
  beginStudentPractice,
  createParentAccount,
  createStudent,
  getPendingTeacherApplications,
  getStudentLearningTimeSummary,
  getTeacherApplicationStatus,
  listAccessibleStudents,
  listLearningSessions,
  listStudentAccess,
  listStudentProgress,
  listStudentQuestionAttempts,
  removeStudentAccess,
  restoreStudent,
  reviewTeacherApplication,
  setStudentDifficulty,
  setStudentDailyTimeLimit,
  updateStudent,
} from "./students.js";
import { requireSupabase } from "./supabase.js";
import { estimateSessionSeconds, formatElapsedTime } from "./screen-time.js";
import {
  createStructuredStudentReview,
  listStructuredStudentReviews,
  listStudentMessages,
  updateStructuredStudentReview,
} from "./reviews.js";
import { AVATARS, getAvatar, getAvatarVisualSpec } from "./profiles.js";
import { renderVisual } from "./ui.js";
import { renderBloom } from "./mascot.js";
import { mountBloomBuddySidePanel, publishBuddyAdultContext } from "./bloom-buddy.js";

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

mountBloomBuddySidePanel(byId("buddy-side-panel"));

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

function renderAnimalAvatarPicker(container, selectedId, onChange) {
  if (!container) return;
  const activeId = AVATARS.some((av) => av.id === selectedId) ? selectedId : AVATARS[0].id;
  container.replaceChildren();
  for (const av of AVATARS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "avatar-choice-btn";
    btn.dataset.avatarId = av.id;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-label", av.label);
    const isSelected = av.id === activeId;
    btn.setAttribute("aria-checked", String(isSelected));
    btn.classList.toggle("is-selected", isSelected);

    const pic = makeElement("span", undefined, "avatar-choice-pic");
    pic.append(renderVisual(getAvatarVisualSpec(av.id), 48));
    btn.append(pic);

    btn.addEventListener("click", () => {
      for (const other of container.querySelectorAll(".avatar-choice-btn")) {
        const selected = other === btn;
        other.setAttribute("aria-checked", String(selected));
        other.classList.toggle("is-selected", selected);
      }
      onChange(av.id);
    });
    container.append(btn);
  }
}

function populateStudentFormSelects() {
  const avatarInput = byId("student-avatar");
  const avatarPicker = byId("student-avatar-picker");
  if (avatarPicker && avatarInput) {
    renderAnimalAvatarPicker(avatarPicker, avatarInput.value || AVATARS[0].id, (id) => {
      avatarInput.value = id;
    });
  }
}

function applyDashboardRoleView() {
  byId("notifications-panel").hidden = true;
  byId("account-panel").hidden = !isTeacherAccount;
  byId("student-entry-panel").hidden = !isTeacherAccount || !isApprovedTeacher;
  byId("classroom-overview-panel").hidden = !isTeacherAccount;
  byId("student-create-panel").hidden = !isTeacherAccount;
  byId("students-section").hidden = isTeacherAccount;
  const homeworkBox = byId("parent-homework-box");
  if (homeworkBox) homeworkBox.hidden = isTeacherAccount;
  const buddySidePanel = byId("buddy-side-panel");
  if (buddySidePanel) buddySidePanel.hidden = isTeacherAccount && !isApprovedTeacher;
  byId("dashboard-title").textContent = isTeacherAccount ? "Our Classroom" : "Your Child's Learning Journey";
  byId("dashboard-role-intro").textContent = isTeacherAccount
    ? "Manage your learners, track progress, and message parents with Bloom Buddy."
    : "Check today's fun homework, view progress, and message your teacher in Bloom Buddy.";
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

async function renderNotificationsPanel() {
  const panel = byId("notifications-panel");
  if (panel) panel.hidden = true;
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
      makeElement("span", ` â€” ${application.email}`),
      makeElement("span", ` â€” submitted ${new Date(application.submitted_at).toLocaleDateString()}`)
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

function calculatePracticeStreak(progressRows, sessions) {
  const days = new Set();
  for (const row of progressRows || []) {
    if (row.completed_at) days.add(new Date(row.completed_at).toISOString().slice(0, 10));
  }
  for (const session of sessions || []) {
    if (session.started_at) days.add(new Date(session.started_at).toISOString().slice(0, 10));
  }
  if (days.size === 0) return 0;
  const sorted = [...days].sort().reverse();
  let streak = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = Date.parse(`${sorted[i - 1]}T00:00:00Z`);
    const curr = Date.parse(`${sorted[i]}T00:00:00Z`);
    if (prev - curr === 86_400_000) streak += 1;
    else break;
  }
  return streak;
}

async function renderStudentActivity(student, catalog) {
  const detail = makeElement("details", undefined, "panel sub-panel");
  detail.open = true;
  const summary = makeElement("summary", "Progress & Recent Sessions");
  detail.append(summary);
  const content = makeElement("div", "Loading progress...");
  detail.append(content);

  async function loadActivity() {
    if (detail.dataset.loaded === "true") return;
    try {
      const [progress, sessions] = await Promise.all([
        listStudentProgress(student.id),
        listLearningSessions(student.id),
      ]);
      let learningTime;
      try {
        learningTime = await getStudentLearningTimeSummary(student.id);
      } catch (error) {
        console.error("Could not load student learning-time summary.", error);
      }

      content.replaceChildren();

      const completedSet = new Set(progress.map((p) => p.activity_id));
      const streakDays = calculatePracticeStreak(progress, sessions);
      const totalTimeText = learningTime ? formatElapsedTime(learningTime.totalSeconds) : "0:00";

      const statsRow = makeElement("div", undefined, "progress-summary-pills");
      statsRow.append(
        makeElement("span", `${completedSet.size}/${catalog.length || 13} completed`, "badge-pill"),
        makeElement("span", `${completedSet.size} stars`, "badge-pill"),
        makeElement("span", `${streakDays}d streak`, "badge-pill"),
        makeElement("span", `${totalTimeText} practiced`, "badge-pill")
      );
      content.append(statsRow);

      const history = makeElement("ul", undefined, "compact-progress-list");
      for (const row of progress.slice(0, 6)) {
        const scoreText = Number.isInteger(row.score) && Number.isInteger(row.total)
          ? `${row.score}/${row.total}`
          : "done";
        const star = row.is_first_completion ? "★ " : "";
        const dateText = row.completed_at ? new Date(row.completed_at).toLocaleDateString() : "";
        history.append(
          makeElement("li", `${star}${row.activity_id} — ${scoreText}${dateText ? ` (${dateText})` : ""}`)
        );
      }
      if (!progress.length) history.append(makeElement("li", "No completed activities yet."));
      content.append(makeElement("h4", "Recent Activity"), history);

      const sessionList = makeElement("ul", undefined, "compact-progress-list");
      for (const session of sessions.slice(0, 4)) {
        const elapsed = session.duration_seconds ?? estimateSessionSeconds(session.started_at, session.last_seen_at);
        sessionList.append(
          makeElement("li", `${new Date(session.started_at).toLocaleDateString()} — ${session.activity_id || "learning"} (${formatElapsedTime(elapsed)})`)
        );
      }
      if (!sessions.length) sessionList.append(makeElement("li", "No sessions recorded yet."));
      content.append(makeElement("h4", "Recent Sessions"), sessionList);

      detail.dataset.loaded = "true";
      detail.open = true;
    } catch (error) {
      content.textContent = error.message || "Could not load student progress.";
    }
  }

  summary.addEventListener("click", (event) => {
    if (detail.dataset.loaded === "true") return;
    event.preventDefault();
    void loadActivity();
  });

  return {
    element: detail,
    load: loadActivity,
  };
}

function makeStarRating(labelText, name, initialValue = 0) {
  const selectedInitial = Number.isInteger(initialValue) && initialValue >= 1 && initialValue <= 5 ? initialValue : 0;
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
    if (value > 0 && value <= selectedInitial) label.classList.add("is-selected");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = name;
    input.value = String(value);
    input.checked = value === selectedInitial;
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

function makeStructuredReviewForm(studentId, existingReview = null, onCancel = null) {
  const isEdit = Boolean(existingReview?.id);
  const suffix = isEdit ? `edit-${existingReview.id}` : `new-${studentId}`;
  const form = document.createElement("form");
  form.className = "structured-review-form compact-review-form";

  const typeLabel = makeElement("label", "Type");
  const type = document.createElement("select");
  for (const [value, label] of [
    ["review", "Progress Review"],
    ["observation", "Classroom Observation"],
    ["feedback", "Parent Note"],
  ]) {
    const option = makeElement("option", label);
    option.value = value;
    type.append(option);
  }
  if (existingReview?.review_type) type.value = existingReview.review_type;
  typeLabel.append(type);

  const ratingsGrid = makeElement("div", undefined, "ratings-grid compact-ratings-grid");
  const rFocus = makeStarRating("Focus", `review-${suffix}-attention`, existingReview?.rating_attention);
  const rCommunication = makeStarRating("Communication", `review-${suffix}-communication`, existingReview?.rating_communication);
  const rIndependence = makeStarRating("Independence", `review-${suffix}-independence`, existingReview?.rating_independence);
  ratingsGrid.append(
    rFocus.fieldset,
    rCommunication.fieldset,
    rIndependence.fieldset
  );

  const makeBox = (labelText, placeholder = "", initialText = "") => {
    const lbl = makeElement("label", labelText);
    const ta = document.createElement("textarea");
    ta.rows = 2;
    ta.maxLength = 1500;
    if (placeholder) ta.placeholder = placeholder;
    if (initialText) ta.value = initialText;
    lbl.append(ta);
    return { lbl, ta };
  };

  const sStrengths = makeBox("Strengths & progress", "What went well?", existingReview?.strengths || "");
  const sNotes = makeBox(
    "Notes & next steps",
    "Short note for parents...",
    existingReview?.classroom_observations || existingReview?.content || ""
  );
  const sHomework = makeBox(
    "Fun homework message (shown at top of Parent View)",
    "e.g. Play Counting Coins together for 5 minutes!",
    existingReview?.parent_suggestions || ""
  );

  const status = makeElement("p");
  status.setAttribute("role", "status");
  const save = makeElement("button", isEdit ? "Save changes" : "Save review", "btn");
  save.type = "submit";

  const actions = makeElement("div", undefined, "hero-actions");
  actions.append(save);
  if (isEdit && typeof onCancel === "function") {
    const cancelBtn = makeElement("button", "Cancel", "btn secondary");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => onCancel());
    actions.append(cancelBtn);
  }

  form.append(
    typeLabel,
    ratingsGrid,
    sStrengths.lbl,
    sNotes.lbl,
    sHomework.lbl,
    status,
    actions
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const writtenReview = [sStrengths.ta, sNotes.ta, sHomework.ta].some((field) => field.value.trim());
    if (!writtenReview) {
      status.textContent = "Write a short note before saving.";
      return;
    }
    status.textContent = "";
    save.disabled = true;
    try {
      const payload = {
        reviewType: type.value,
        content: sNotes.ta.value || sStrengths.ta.value || sHomework.ta.value,
        ratings: {
          attention: rFocus.value(),
          communication: rCommunication.value(),
          independence: rIndependence.value(),
        },
        sections: {
          strengths: sStrengths.ta.value,
          classroom_observations: sNotes.ta.value,
          parent_suggestions: sHomework.ta.value,
        },
      };
      if (isEdit) {
        await updateStructuredStudentReview({ reviewId: existingReview.id, ...payload });
        showMessage("Teacher review updated.", "good");
      } else {
        await createStructuredStudentReview({ studentId, ...payload });
        showMessage("Teacher review saved.", "good");
      }
      await refreshDashboard();
    } catch (error) {
      reportError(isEdit ? "Could not update teacher review." : "Could not save teacher review.", error);
    } finally {
      save.disabled = false;
    }
  });

  return form;
}

async function renderStudentReviews(student, canManage, onReplyToReview) {
  const detail = makeElement("details", undefined, "panel sub-panel");
  detail.open = true;
  const summary = makeElement("summary", "Teacher Reviews & Feedback");
  detail.append(summary);
  const content = makeElement(
    "div",
    canManage ? "Loading teacher reviews..." : "Loading teacher reviews..."
  );
  detail.append(content);

  async function loadReviews() {
    if (detail.dataset.loaded === "true") return;
    const reviews = await listStructuredStudentReviews(student.id);
    content.replaceChildren();
    if (canManage) {
      const create = makeElement("details");
      create.open = reviews.length === 0;
      create.append(
        makeElement("summary", "Write a new teacher review"),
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
      const edited = review.updated_at && review.created_at && review.updated_at !== review.created_at ? " (edited)" : "";
      item.append(
        makeElement("h4", `${review.review_type[0].toUpperCase()}${review.review_type.slice(1)} — ${date}${author}${edited}`)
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
        ["Classroom notes", review.classroom_observations],
        ["Fun homework", review.parent_suggestions],
      ]) {
        if (value) {
          const p = makeElement("p");
          p.append(makeElement("strong", `${heading}: `), document.createTextNode(value));
          item.append(p);
        }
      }

      if (canManage && student.is_active) {
        const editWrap = makeElement("div");
        const editBtn = makeElement("button", "Edit review", "btn secondary");
        editBtn.type = "button";
        editBtn.addEventListener("click", () => {
          editWrap.replaceChildren(
            makeStructuredReviewForm(student.id, review, () => {
              editWrap.replaceChildren(editBtn);
            })
          );
        });
        editWrap.append(editBtn);
        item.append(editWrap);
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
    getLatestReviews: async () => {
      await loadReviews();
      return listStructuredStudentReviews(student.id);
    },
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
      ? `Bloom Buddy is cheering ${student.name} on â€” what a lovely growing garden!`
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
      makeElement("span", isComplete ? "â˜…" : "âœ¿", "activity-flower"),
      makeElement("h4", activity.title),
      makeElement("p", isComplete ? "Activity completed" : student.is_active ? "Ready to explore" : "Not completed"),
      makeElement("p", `${starIds.has(activity.id) ? "â˜… 1 star earned" : "â˜† No star yet"}`, "activity-star-count")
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
        `â˜… ${activity?.title || row.activity_id} â€” ${row.completed_at ? new Date(row.completed_at).toLocaleDateString() : "completed"}`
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
          ? `${starIds.size} activity stars collected â€” a wonderful learning garden!`
          : starIds.size >= 5
            ? `${starIds.size} activity stars collected â€” the garden is growing!`
            : `${starIds.size} activity ${starIds.size === 1 ? "star" : "stars"} collected â€” a lovely start!`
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
        renderClassroomOverview(students, () => {}, currentSession.user.id),
      ]);
      const rosterList = byId("teacher-roster-list");
      if (rosterList) {
        rosterList.replaceChildren(
          makeElement("p", "No students added yet. Add your first learner below.", "hint-text")
        );
      }
    } else {
      byId("students-section").hidden = false;
      byId("classroom-overview-panel").hidden = true;
    }
    publishBuddyAdultContext({ role: isTeacherAccount ? "teacher" : "parent", students });
    await renderNotificationsPanel(studentsById, notificationHandlers);
    return;
  }

  if (!isTeacherAccount) {
    byId("students-section").hidden = false;
    byId("classroom-overview-panel").hidden = true;
    const homeworkBox = byId("parent-homework-box");
    const homeworkArt = byId("parent-homework-art");
    const homeworkList = byId("parent-homework-list");
    if (homeworkArt) homeworkArt.replaceChildren(renderBloom("cheering", 64));
    if (homeworkList) homeworkList.replaceChildren();
    if (homeworkBox) homeworkBox.hidden = false;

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
          student.is_active
            ? `Level: ${(student.difficulty || "medium").toUpperCase()} • Every little step helps the garden grow.`
            : "Saved learning history remains available.",
          "hint-text"
        )
      );
      if (!student.is_active) {
        card.append(makeElement("p", "This profile is archived. Historical progress, reviews, and messages are read-only.", "notice"));
        void listStudentMessages(student.id).catch(() => []);
      }
      card.append(header);
      if (student.is_active) {
        const launchRow = makeElement("div", undefined, "hero-actions");
        const playBtn = makeElement("a", `Start learning session for ${student.name}`, "btn");
        playBtn.href = "activities.html";
        playBtn.addEventListener("click", async (event) => {
          event.preventDefault();
          playBtn.setAttribute("aria-disabled", "true");
          try {
            await beginStudentPractice(student);
            window.location.href = playBtn.href;
          } catch (error) {
            reportError("Could not launch your child's learning session.", error);
          } finally {
            playBtn.removeAttribute("aria-disabled");
          }
        });
        launchRow.append(playBtn);
        card.append(launchRow);
      }
      card.append(await renderParentJourney(student, catalog));
      const reviews = await renderStudentReviews(student, false);
      const studentReviews = await reviews.getLatestReviews().catch(() => []);
      card.append(reviews.element);
      list.append(card);

      if (homeworkList) {
        const latestHw = studentReviews.find((r) => r.parent_suggestions?.trim())
          || studentReviews.find((r) => r.content?.trim());
        const hwItem = makeElement("div", undefined, "parent-homework-item");
        const hwTitle = makeElement("h3", `🌟 ${student.name}'s Homework`);
        const hwMsg = makeElement(
          "p",
          latestHw?.parent_suggestions?.trim()
            || latestHw?.content?.trim()
            || "Play any fun game together for 5–10 minutes today!",
          "parent-homework-message"
        );
        hwItem.append(hwTitle, hwMsg);
        if (latestHw?.created_at) {
          hwItem.append(
            makeElement(
              "p",
              `From teacher • ${new Date(latestHw.created_at).toLocaleDateString()}`,
              "hint-text"
            )
          );
        }
        homeworkList.append(hwItem);
      }
    }
    publishBuddyAdultContext({ role: "parent", students });
    return;
  }
  byId("students-section").hidden = true;
  const profileCards = new Map();
  const profileLoaders = new Map();
  const profileContent = byId("student-profile-content");
  const profileDialogTitle = byId("student-profile-dialog-title");
  const openStudentProfile = (studentId) => {
    const student = students.find((entry) => entry.id === studentId);
    const profile = profileCards.get(studentId);
    if (!student || !profile) throw new Error("This student profile is not available.");
    profileDialogTitle.textContent = `${student.name}'s learner profile`;
    profileContent.replaceChildren(profile);
    void profileLoaders.get(studentId)?.();
    publishBuddyAdultContext({ role: "teacher", students, selectedStudentId: studentId });
    if (typeof profileDialog.showModal === "function") profileDialog.showModal();
    else profileDialog.setAttribute("open", "");
  };
  renderClassroomOverview(students, openStudentProfile, currentSession.user.id);
  const rosterList = byId("teacher-roster-list");
  if (rosterList) {
    rosterList.replaceChildren();
    for (const student of students) {
      const rosterBtn = makeElement("button", undefined, "btn secondary teacher-roster-card");
      rosterBtn.type = "button";
      const avatar = makeElement("span", undefined, "profile-pic small-pic");
      avatar.append(renderVisual(getAvatarVisualSpec(student.avatar), 40));
      const info = makeElement("span", undefined, "teacher-roster-info");
      info.append(
        makeElement("strong", student.name),
        makeElement(
          "span",
          `${student.is_active ? "Active" : "Archived"} • ${(student.difficulty || "medium").toUpperCase()}${student.desk_number ? ` • Desk ${student.desk_number}` : ""}`,
          "hint-text"
        )
      );
      rosterBtn.append(avatar, info);
      rosterBtn.addEventListener("click", () => openStudentProfile(student.id));
      rosterList.append(rosterBtn);
    }
  }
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
        `Character: ${getAvatar(student.avatar).label} â€¢ Level: ${(student.difficulty || "medium").toUpperCase()}`,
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
      settingsPanel.open = true;
      settingsPanel.append(makeElement("summary", "Student Settings & Difficulty Level"));

      const form = document.createElement("form");
      const nameLabel = makeElement("label", "Name or nickname");
      const nameInput = document.createElement("input");
      nameInput.value = student.name;
      nameInput.maxLength = 100;
      nameInput.required = true;
      nameLabel.append(nameInput);

      const avatarLabel = makeElement("label", "Character avatar");
      let selectedEditAvatar = AVATARS.some((av) => av.id === student.avatar) ? student.avatar : AVATARS[0].id;
      const avatarPicker = makeElement("div", undefined, "avatar-picker-grid");
      renderAnimalAvatarPicker(avatarPicker, selectedEditAvatar, (id) => {
        selectedEditAvatar = id;
      });
      avatarLabel.append(avatarPicker);

      const difficultyLabel = makeElement("label", "Activity difficulty level");
      const difficultySelect = document.createElement("select");
      for (const lvl of ["easy", "medium", "hard"]) {
        const opt = makeElement("option", `${lvl[0].toUpperCase()}${lvl.slice(1)}`);
        opt.value = lvl;
        if (lvl === (student.difficulty || "medium")) opt.selected = true;
        difficultySelect.append(opt);
      }
      difficultyLabel.append(difficultySelect);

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
        timeLimitLabel,
        makeElement("p", "Learning time resets daily at midnight UTC.", "hint-text"),
        saveBtn
      );

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        saveBtn.disabled = true;
        try {
          await updateStudent({ studentId: student.id, name: nameInput.value, avatar: selectedEditAvatar });
          if (difficultySelect.value !== (student.difficulty || "medium")) {
            await setStudentDifficulty({ studentId: student.id, difficulty: difficultySelect.value });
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
      if (student.is_active) {
        const parentPanel = makeElement("details", undefined, "sub-panel parent-account-panel");
        parentPanel.open = true;
        parentPanel.append(
          makeElement("summary", "Create a parent account"),
          makeElement(
            "p",
            "Create a login username (or email) and password for the parent, then share it directly.",
            "hint-text parent-account-note"
          )
        );
        const parentForm = document.createElement("form");
        parentForm.className = "parent-account-form";

        const emailField = makeElement("div", undefined, "field");
        const emailId = `parent-username-${student.id}`;
        const emailLabel = makeElement("label", "Parent username or email");
        emailLabel.htmlFor = emailId;
        const emailInput = document.createElement("input");
        emailInput.id = emailId;
        emailInput.type = "text";
        emailInput.maxLength = 254;
        emailInput.autocomplete = "username";
        emailInput.placeholder = "e.g. parent1 or parent@example.com";
        emailInput.required = true;
        emailField.append(emailLabel, emailInput);

        const passwordField = makeElement("div", undefined, "field");
        const passwordId = `parent-password-${student.id}`;
        const passwordLabel = makeElement("label", "Parent password (at least 10 characters)");
        passwordLabel.htmlFor = passwordId;
        const passwordInput = document.createElement("input");
        passwordInput.id = passwordId;
        passwordInput.type = "password";
        passwordInput.minLength = 10;
        passwordInput.maxLength = 128;
        passwordInput.autocomplete = "new-password";
        passwordInput.placeholder = "At least 10 characters";
        passwordInput.required = true;
        passwordField.append(passwordLabel, passwordInput);

        const parentFormStatus = makeElement("p", "", "feedback");
        parentFormStatus.setAttribute("role", "status");

        const createParentButton = makeElement("button", "Create & link parent account", "btn");
        createParentButton.type = "submit";
        parentForm.append(emailField, passwordField, parentFormStatus, createParentButton);
        parentForm.addEventListener("submit", async (event) => {
          event.preventDefault();
          createParentButton.disabled = true;
          parentFormStatus.textContent = "";
          const typedIdentifier = emailInput.value.trim();
          try {
            const createdParent = await createParentAccount({
              studentId: student.id,
              email: typedIdentifier,
              password: passwordInput.value,
            });
            parentForm.reset();
            parentFormStatus.dataset.kind = "good";
            parentFormStatus.textContent = `Parent account ready! Parent can sign in as "${typedIdentifier}" (${createdParent.email}).`;
            showMessage(`Parent account created and linked to ${student.name}.`, "good");
            await refreshDashboard();
          } catch (error) {
            parentFormStatus.dataset.kind = "gentle";
            parentFormStatus.textContent = error?.message || "Could not create the parent account.";
            reportError("Could not create and link the parent account.", error);
          } finally {
            createParentButton.disabled = false;
          }
        });
        parentPanel.append(parentForm);
        item.append(parentPanel);
      }

      if (isOwner) {
        const connections = await listStudentAccess(student.id);
        const accessList = makeElement("ul", undefined, "linked-access-list");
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
        item.append(makeElement("h4", "Linked Parents"), accessList);
      }
    }

    const reviewsComponent = await renderStudentReviews(student, canManage);
    const activityComponent = await renderStudentActivity(student, catalog);
    item.append(activityComponent.element);

    const reviewsAndRemoveRow = makeElement("div", undefined, "student-reviews-and-remove");
    reviewsAndRemoveRow.append(reviewsComponent.element);
    if (canManage) {
      const removeBox = makeElement("div", undefined, "sub-panel student-remove-card");
      if (student.is_active) {
        removeBox.append(
          makeElement("h4", "Remove student"),
          makeElement("p", "Remove this learner from active classroom desks.", "hint-text")
        );
        const archive = makeElement("button", "Remove student", "btn danger-btn");
        archive.type = "button";
        archive.addEventListener("click", async () => {
          if (!window.confirm(`Remove ${student.name} from active classroom desks? Their progress and reviews stay safely archived.`)) return;
          archive.disabled = true;
          try {
            await archiveStudent(student.id);
            await refreshDashboard();
            showMessage("Student removed from active classroom; saved progress and reviews remain archived.", "good");
          } catch (error) {
            reportError("Could not remove student.", error);
            archive.disabled = false;
          }
        });
        removeBox.append(archive);
      } else {
        removeBox.append(
          makeElement("h4", "Restore student"),
          makeElement("p", "Return this learner to an open desk.", "hint-text")
        );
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
        removeBox.append(restore);
      }
      reviewsAndRemoveRow.append(removeBox);
    }
    item.append(reviewsAndRemoveRow);
    profileLoaders.set(student.id, async () => {
      await Promise.all([
        activityComponent.load(),
        reviewsComponent.load().catch(() => {}),
      ]);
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
  publishBuddyAdultContext({ role: "teacher", students });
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

let activeSessionUserId = null;
let sessionLoadPromise = Promise.resolve();

async function showSession(session) {
  currentSession = session;
  if (!session) {
    activeSessionUserId = null;
    isTeacherAccount = false;
    isApprovedTeacher = false;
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
      try {
        const urlRole = new URLSearchParams(window.location.search).get("role");
        profile = await ensureMyProfile(urlRole);
      } catch (repairError) {
        reportRoleError(
          "You are signed in, but BloomPath could not read your saved account role. Apply the latest Supabase SQL migration and try again.",
          repairError || error
        );
        return;
      }
    }
    if (profile?.account_role !== "parent" && profile?.account_role !== "teacher") {
      try {
        const urlRole = new URLSearchParams(window.location.search).get("role");
        profile = await ensureMyProfile(urlRole);
      } catch (repairError) {
        console.error("Could not repair account role.", repairError);
      }
    }
    byId("profile-full-name").value = profile.full_name;
    try {
      if (!(await loadTeacherState(profile))) return;
    } catch (error) {
      reportRoleError(error.message, error);
      return;
    }
    activeSessionUserId = session.user.id;
    await renderApplications();
    await refreshDashboard();
  } catch (error) {
    reportError("Could not load your dashboard.", error);
  }
}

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
      difficulty: byId("student-difficulty").value,
    });
    studentCreated = true;
    if (!created?.id) throw new Error("The new learner's profile could not be confirmed.");
    event.currentTarget.reset();
    byId("student-avatar").value = AVATARS[0].id;
    populateStudentFormSelects();
    selectedDeskNumber = null;
    await refreshDashboard();
    showMessage("Student profile created with its character and difficulty level.", "good");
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
    if (!studentCreated) button.disabled = !isApprovedTeacher;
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
    if (nextSession?.user?.id && nextSession.user.id === activeSessionUserId) {
      currentSession = nextSession;
      return;
    }
    sessionLoadPromise = sessionLoadPromise
      .then(() => showSession(nextSession))
      .catch((error) => reportError("Could not refresh account state.", error));
  });
} catch (error) {
  dashboardStatus.textContent = error.message || "Parent and Teacher account services are not configured.";
  hideDashboard();
}

window.addEventListener("pagehide", () => authUnsubscribe?.());



