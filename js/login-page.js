import { el, renderVisual } from "./ui.js";
import { createMascotBanner } from "./mascot.js";
import { SECRET_OBJECTS, getAvatarVisualSpec } from "./profiles.js";
import { createListenButton } from "./speech.js";
import {
  getSession,
  getMyProfile,
  registerAdult,
  signIn,
  signOut,
  updatePassword,
} from "./auth.js";
import {
  clearActiveStudent,
  endStudentPractice,
  getActiveStudentId,
  loginStudentWithSecret,
  lookupClassroomRoster,
} from "./students.js";
import { isSupabaseConfigured } from "./supabase.js";

const mascotSlot = document.getElementById("login-mascot-slot");
const studentPanel = document.getElementById("student-panel");
const adultPanel = document.getElementById("adult-panel");
const loginTitle = document.getElementById("login-title");
const adultTitle = document.getElementById("adult-title");
const authMessage = document.getElementById("auth-message");
const adultAuthForm = document.getElementById("adult-auth-form");
const registerButton = document.getElementById("adult-register");

const classroomStep = document.getElementById("classroom-step");
const classroomForm = document.getElementById("classroom-code-form");
const classroomInput = document.getElementById("classroom-code");
const findClassroomBtn = document.getElementById("find-classroom-btn");
const keypadModeToggle = document.getElementById("classroom-mode-toggle");
const keypadCaption = document.getElementById("keypad-caption");
const numberPad = document.getElementById("classroom-number-pad");
const letterPad = document.getElementById("classroom-letter-pad");
const backspaceButton = document.getElementById("classroom-backspace");
const clearCodeButton = document.getElementById("classroom-clear");

const rosterStep = document.getElementById("roster-step");
const rosterHeading = document.getElementById("roster-heading");
const rosterList = document.getElementById("roster-list");
const changeClassroomBtn = document.getElementById("change-classroom-btn");

const secretStep = document.getElementById("secret-object-step");
const secretHeading = document.getElementById("secret-heading");
const selectedStudentPrompt = document.getElementById("selected-student-prompt");
const secretGrid = document.getElementById("secret-object-grid");
const changeStudentBtn = document.getElementById("change-student-btn");
const continueStudentButton = document.getElementById("continue-student-btn");
const studentMessage = document.getElementById("student-login-message");

const pageParams = new URLSearchParams(window.location.search);
const logoutRequested = pageParams.get("logout") === "1";
const role = pageParams.get("role");
const adultRole = role === "parent" || role === "teacher" ? role : null;
document.documentElement.dataset.loginRole = adultRole || "student";

if (logoutRequested) {
  try {
    await endStudentPractice();
  } catch (error) {
    console.error("Could not close the student practice session.", error);
    const logoutMessage = document.getElementById("student-session-message");
    if (logoutMessage) {
      logoutMessage.textContent = "Your browser session was cleared, but the saved practice session could not be closed.";
    }
  }
  window.history.replaceState({}, "", `${window.location.pathname}?role=student`);
}

if (studentPanel) studentPanel.hidden = Boolean(adultRole);
if (adultPanel) adultPanel.hidden = !adultRole;

if (getActiveStudentId() && !logoutRequested && !adultRole) {
  if (studentPanel) studentPanel.hidden = true;
  if (adultPanel) adultPanel.hidden = true;
  window.location.replace("activities.html");
}

if (loginTitle && adultRole) {
  loginTitle.textContent = adultRole === "teacher" ? "Teacher Login" : "Parent Login";
  document.title = `${adultRole === "teacher" ? "Teacher" : "Parent"} account | BloomPath`;
}
if (adultTitle && adultRole) {
  adultTitle.textContent = adultRole === "teacher" ? "Welcome, Teacher!" : "Welcome back!";
}

if (mascotSlot) {
  const greeting = adultRole
    ? {
        message:
          adultRole === "teacher"
            ? "Ready to grow something wonderful?"
            : "Let's learn and grow together!",
      }
    : {
        message: "Hi, little learner!",
        speakText: "Hi, little learner!",
        clipKey: "greeting.login",
      };
  mascotSlot.replaceChildren(createMascotBanner({
    mood: adultRole === "teacher" ? "curious" : "happy",
    size: adultRole ? 120 : 168,
    ...greeting,
  }));
}

function showStudentMessage(text, kind = "gentle") {
  if (!studentMessage) return;
  studentMessage.textContent = text;
  studentMessage.dataset.kind = kind;
  studentMessage.hidden = !text;
}

function showAuthMessage(text, kind = "gentle") {
  if (!authMessage) return;
  authMessage.textContent = text;
  authMessage.dataset.kind = kind;
  authMessage.hidden = !text;
}

function getAdultCredentials() {
  const email = document.getElementById("adult-email")?.value?.trim() || "";
  return {
    email,
    fullName: email.includes("@") ? email.split("@")[0].slice(0, 100) : "",
    password: document.getElementById("adult-password")?.value,
  };
}

function friendlyAuthError(error, fallback) {
  const message = error instanceof Error ? error.message : "";
  if (/Please enter a valid email address|Please use a password with at least/i.test(message)) {
    return message;
  }
  if (/account role|teacher role|database migration/i.test(message)) return message;
  return fallback;
}

async function redirectAdultToDashboard() {
  let profile;
  try {
    profile = await getMyProfile();
  } catch (error) {
    console.error("Could not verify the saved adult account role.", error);
    throw new Error("We couldn't verify your saved account role. Apply the account-role migration, then try signing in again.");
  }
  if (profile.account_role !== "parent" && profile.account_role !== "teacher") {
    throw new Error("BloomPath could not verify your saved account role. Apply the account-role migration, then have an administrator resolve any older account with no saved role.");
  }
  window.location.href = `dashboard.html?role=${profile.account_role}`;
}

if (registerButton) {
  registerButton.addEventListener("click", async () => {
    const credentials = getAdultCredentials();
    showAuthMessage("", "info");
    registerButton.disabled = true;
    try {
      const result = await registerAdult(credentials);
      showAuthMessage(
        result.session
          ? "Your account is ready!"
          : "Your account was created. Sign in when it is ready.",
        "good"
      );
      if (result.session) {
        await redirectAdultToDashboard();
      }
    } catch (error) {
      showAuthMessage(friendlyAuthError(error, "We couldn't create your account. Check your details and try again."));
    } finally {
      registerButton.disabled = false;
    }
  });
}

const loginButton = document.getElementById("adult-login");
if (adultAuthForm && loginButton) {
  adultAuthForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const { email, password } = getAdultCredentials();
    showAuthMessage("", "info");
    loginButton.disabled = true;
    try {
      await signIn(email, password);
      await redirectAdultToDashboard();
    } catch (error) {
      showAuthMessage(friendlyAuthError(error, "We couldn't sign you in. Check your email and password, then try again."));
    } finally {
      loginButton.disabled = false;
    }
  });
}

const recoveryPanel = document.getElementById("password-recovery");
const recoveryType = new URLSearchParams(window.location.hash.slice(1)).get("type");
if (recoveryPanel && recoveryType === "recovery") {
  recoveryPanel.hidden = false;
  getSession().catch(() => showAuthMessage("This password link has expired. Please ask for a new one."));
}

const savePasswordButton = document.getElementById("adult-save-password");
if (savePasswordButton) {
  savePasswordButton.addEventListener("click", async () => {
    savePasswordButton.disabled = true;
    try {
      await updatePassword(document.getElementById("adult-new-password")?.value);
      showAuthMessage("Your password was updated. You can sign in now.", "good");
      recoveryPanel.hidden = true;
    } catch (error) {
      showAuthMessage(friendlyAuthError(error, "We couldn't update your password. Please try again."));
    } finally {
      savePasswordButton.disabled = false;
    }
  });
}

// ---------- Student Two-Step Classroom Login ----------

let verifiedClassroomCode = "";
let rosterStudents = [];
let selectedStudent = null;
let selectedSecretObject = "";

function showStep(step) {
  const codeVerified = step !== "classroom";
  if (classroomStep) classroomStep.dataset.verified = String(codeVerified);
  if (classroomInput) classroomInput.disabled = codeVerified;
  if (findClassroomBtn) {
    findClassroomBtn.hidden = codeVerified;
    findClassroomBtn.disabled = classroomInput?.value.length !== 10;
  }
  if (keypadModeToggle) keypadModeToggle.disabled = codeVerified;
  if (numberPad) {
    for (const button of numberPad.querySelectorAll("button")) button.disabled = codeVerified;
  }
  if (letterPad) {
    for (const button of letterPad.querySelectorAll("button")) button.disabled = codeVerified;
  }
  if (backspaceButton) backspaceButton.disabled = codeVerified;
  if (clearCodeButton) clearCodeButton.disabled = codeVerified;
  if (rosterStep) rosterStep.hidden = step === "classroom";
  if (secretStep) secretStep.hidden = step !== "secret";
  if (changeStudentBtn) changeStudentBtn.hidden = step !== "secret";
}

function renderRoster(students) {
  if (!rosterList) return;
  if (!Array.isArray(students) || students.length === 0) {
    rosterList.replaceChildren(
      el("li", {}, el("p", { class: "notice", text: "No learner cards yet. Ask your teacher for help." }))
    );
    return;
  }

  const items = students.map((student) => {
    const button = el("button", { class: "profile-card", type: "button" }, [
      el("span", { class: "profile-pic" }, renderVisual(getAvatarVisualSpec(student.avatar), 72)),
      el("span", { class: "profile-name", text: student.name }),
      el("span", { class: "profile-pick-label", text: "Choose me" }),
    ]);

    button.addEventListener("click", () => {
      selectedStudent = student;
      selectedSecretObject = "";
      for (const profileButton of rosterList.querySelectorAll(".profile-card")) {
        profileButton.setAttribute("aria-current", String(profileButton === button));
      }
      if (continueStudentButton) continueStudentButton.disabled = true;
      if (selectedStudentPrompt) {
        selectedStudentPrompt.textContent = `Hi ${student.name}!`;
      }
      showStudentMessage("", "info");
      showStep("secret");
      renderSecretObjectGrid();
      secretHeading?.focus();
    });

    return el("li", {}, button);
  });

  rosterList.replaceChildren(...items);
}

function renderSecretObjectGrid() {
  if (!secretGrid) return;
  const wrapped = SECRET_OBJECTS.map((item) => {
    const btn = el("button", {
      class: "secret-object-card",
      type: "button",
      "aria-pressed": String(selectedSecretObject === item.id),
    }, [
      el("span", { class: "secret-object-emoji", "aria-hidden": "true", text: item.emoji }),
      el("span", { class: "secret-object-label", text: item.label }),
      el("span", { class: "secret-object-selected", text: "Selected" }),
    ]);
    if (selectedSecretObject === item.id) btn.classList.add("is-selected");
    btn.addEventListener("click", () => {
      selectedSecretObject = item.id;
      for (const card of secretGrid.querySelectorAll(".secret-object-card")) {
        const selected = card === btn;
        card.setAttribute("aria-pressed", String(selected));
        card.classList.toggle("is-selected", selected);
      }
      if (continueStudentButton) continueStudentButton.disabled = false;
      showStudentMessage("", "info");
    });
    const listenBtn = createListenButton(item.label, "Listen", {
      compact: true,
      ariaLabel: `Listen to ${item.label}`,
    });
    return el("div", { class: "option-wrap" }, [btn, listenBtn]);
  });
  secretGrid.replaceChildren(...wrapped);
}

function updateClassroomCode() {
  if (!classroomInput) return;
  const normalized = classroomInput.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, "").slice(0, 10);
  if (classroomInput.value !== normalized) classroomInput.value = normalized;
  if (findClassroomBtn) findClassroomBtn.disabled = normalized.length !== 10;
}

for (const keyButton of numberPad?.querySelectorAll("[data-code-key]") || []) {
  keyButton.addEventListener("click", () => {
    if (!classroomInput || classroomInput.disabled) return;
    classroomInput.value += keyButton.dataset.codeKey;
    updateClassroomCode();
  });
}

if (letterPad) {
  const letterButtons = [..."ABCDEFGHJKLMNPQRSTUVWXYZ"].map((letter) => {
    const button = el("button", { class: "login-keypad-key", type: "button", "data-code-key": letter, text: letter });
    button.addEventListener("click", () => {
      if (!classroomInput || classroomInput.disabled) return;
      classroomInput.value += letter;
      updateClassroomCode();
    });
    return button;
  });
  letterPad.replaceChildren(...letterButtons);
}

if (keypadModeToggle && letterPad && numberPad) {
  keypadModeToggle.addEventListener("click", () => {
    const showLetters = letterPad.hidden;
    letterPad.hidden = !showLetters;
    numberPad.hidden = showLetters;
    keypadModeToggle.textContent = showLetters ? "123 numbers" : "ABC letters";
    keypadModeToggle.setAttribute("aria-pressed", String(showLetters));
    if (keypadCaption) keypadCaption.textContent = showLetters ? "Letter keys" : "Number keys";
  });
}

if (classroomInput) classroomInput.addEventListener("input", updateClassroomCode);
if (backspaceButton) {
  backspaceButton.addEventListener("click", () => {
    if (!classroomInput || classroomInput.disabled) return;
    classroomInput.value = classroomInput.value.slice(0, -1);
    updateClassroomCode();
  });
}
if (clearCodeButton) {
  clearCodeButton.addEventListener("click", () => {
    if (!classroomInput || classroomInput.disabled) return;
    classroomInput.value = "";
    updateClassroomCode();
  });
}
updateClassroomCode();

if (classroomForm && classroomInput) {
  classroomForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const rawCode = String(classroomInput.value ?? "").trim().toUpperCase();
    if (rawCode.length !== 10) {
      showStudentMessage("Enter all 10 code characters.", "gentle");
      classroomInput.focus();
      return;
    }

    let supabaseConfigured;
    try {
      supabaseConfigured = isSupabaseConfigured();
    } catch (error) {
      console.error("Could not validate the Supabase classroom configuration.", error);
      showStudentMessage(
        "The classroom sign-in service is not configured correctly. Please ask your teacher for help.",
        "gentle"
      );
      return;
    }

    if (!supabaseConfigured) {
      showStudentMessage("Please ask your teacher for help signing in.", "gentle");
      return;
    }

    if (findClassroomBtn) findClassroomBtn.disabled = true;
    showStudentMessage("Finding your classroom...", "info");

    try {
      const roster = await lookupClassroomRoster(rawCode);
      verifiedClassroomCode = rawCode;
      rosterStudents = Array.isArray(roster) ? roster : [];
      selectedStudent = null;
      selectedSecretObject = "";
      renderRoster(rosterStudents);
      showStep("roster");
      showStudentMessage(
        rosterStudents.length > 0
          ? "Pick your character!"
          : "No learner cards yet. Ask your teacher for help.",
        rosterStudents.length > 0 ? "good" : "info"
      );
      rosterHeading?.focus();
    } catch (error) {
      showStudentMessage(
        /too many classroom code attempts/i.test(error?.message || "")
          ? "Too many tries. Wait a little, then try again."
          : "We couldn't find that classroom. Check the code and try again.",
        "gentle"
      );
      classroomInput.focus();
    } finally {
      if (findClassroomBtn) findClassroomBtn.disabled = false;
    }
  });
}

if (continueStudentButton) {
  continueStudentButton.addEventListener("click", async () => {
    if (!selectedStudent || !selectedSecretObject || !verifiedClassroomCode) return;
    const secretButtons = [...secretGrid.querySelectorAll(".secret-object-card")];
    for (const button of secretButtons) button.disabled = true;
    continueStudentButton.disabled = true;
    showStudentMessage("Checking your picture...", "info");

    try {
      if (isSupabaseConfigured()) {
        const session = await getSession();
        if (session) await signOut();
      }
      clearActiveStudent();

      await loginStudentWithSecret({
        classroomCode: verifiedClassroomCode,
        studentId: selectedStudent.id,
        secretObject: selectedSecretObject,
      });

      window.location.href = "activities.html";
    } catch {
      for (const button of secretButtons) button.disabled = false;
      continueStudentButton.disabled = false;
      showStudentMessage("That picture didn't match. Try again or ask your teacher.", "gentle");
    }
  });
}

if (changeClassroomBtn) {
  changeClassroomBtn.addEventListener("click", () => {
    verifiedClassroomCode = "";
    rosterStudents = [];
    selectedStudent = null;
    selectedSecretObject = "";
    if (classroomInput) classroomInput.value = "";
    if (classroomInput) classroomInput.disabled = false;
    if (keypadModeToggle) keypadModeToggle.disabled = false;
    if (numberPad) for (const button of numberPad.querySelectorAll("button")) button.disabled = false;
    if (letterPad) for (const button of letterPad.querySelectorAll("button")) button.disabled = false;
    if (backspaceButton) backspaceButton.disabled = false;
    if (clearCodeButton) clearCodeButton.disabled = false;
    if (letterPad && numberPad && keypadModeToggle) {
      letterPad.hidden = true;
      numberPad.hidden = false;
      keypadModeToggle.textContent = "ABC letters";
      keypadModeToggle.setAttribute("aria-pressed", "false");
      if (keypadCaption) keypadCaption.textContent = "Number keys";
    }
    updateClassroomCode();
    showStudentMessage("", "info");
    showStep("classroom");
    classroomInput?.focus();
  });
}

if (changeStudentBtn) {
  changeStudentBtn.addEventListener("click", () => {
    selectedStudent = null;
    selectedSecretObject = "";
    if (continueStudentButton) continueStudentButton.disabled = true;
    for (const profileButton of rosterList?.querySelectorAll(".profile-card") || []) {
      profileButton.setAttribute("aria-current", "false");
    }
    showStudentMessage("", "info");
    showStep("roster");
    rosterHeading?.focus();
  });
}
