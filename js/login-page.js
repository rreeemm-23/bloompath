import { el, renderVisual } from "./ui.js";
import { createMascotBanner } from "./mascot.js";
import { AVATARS, getAvatarVisualSpec } from "./profiles.js";
import { createListenButton } from "./speech.js";
import {
  ensureMyProfile,
  getSession,
  getMyProfile,
  registerAdult,
  signIn,
  updatePassword,
} from "./auth.js";
import {
  clearActiveStudent,
  beginStudentPractice,
  beginStudentPracticeByCharacter,
  beginStudentPracticeByStudentAndAvatar,
  endStudentPractice,
  getActiveStudentId,
  listAccessibleStudents,
  listPublicStudentRoster,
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

const rosterStep = document.getElementById("roster-step");
const rosterHeading = document.getElementById("roster-heading");
const rosterList = document.getElementById("roster-list");
const characterStep = document.getElementById("student-character-step");
const characterHeading = document.getElementById("student-character-heading");
const characterGrid = document.getElementById("student-character-grid");
const selectedStudentPrompt = document.getElementById("selected-student-prompt");
const changeStudentBtn = document.getElementById("change-student-btn");
const enterClassroomButton = document.getElementById("enter-classroom-btn");
const studentMessage = document.getElementById("student-login-message");
const studentEntryHelp = document.getElementById("student-entry-help");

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
if (registerButton && adultRole === "parent") {
  registerButton.hidden = true;
  registerButton.remove();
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
  if (/Please enter|Please use a password with at least/i.test(message)) {
    return message;
  }
  if (/email not confirmed/i.test(message)) {
    return "This parent account needs to be verified first. Ask the teacher to recreate or verify it in Supabase.";
  }
  if (/account role|teacher role|database migration/i.test(message)) return message;
  return fallback;
}

async function redirectAdultToDashboard() {
  let profile;
  try {
    profile = await getMyProfile();
  } catch (error) {
    if (typeof ensureMyProfile === "function") {
      try {
        profile = await ensureMyProfile(adultRole);
      } catch (ensureError) {
        console.error("Could not verify or repair the saved adult account role.", ensureError);
        throw new Error("We couldn't verify your saved account role. Apply the account-role migration, then try signing in again.");
      }
    } else {
      console.error("Could not verify the saved adult account role.", error);
      throw new Error("We couldn't verify your saved account role. Apply the account-role migration, then try signing in again.");
    }
  }
  if (profile?.account_role !== "parent" && profile?.account_role !== "teacher") {
    if (typeof ensureMyProfile === "function") {
      try {
        profile = await ensureMyProfile(adultRole);
      } catch (ensureError) {
        console.error("Could not repair missing adult account role.", ensureError);
      }
    }
  }
  if (profile?.account_role !== "parent" && profile?.account_role !== "teacher") {
    throw new Error("BloomPath could not verify your saved account role. Apply the account-role migration, then have an administrator resolve any older account with no saved role.");
  }
  window.location.href = `dashboard.html?role=${profile.account_role}`;
}

if (registerButton && adultRole !== "parent") {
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

// ---------- Teacher-supervised student entry ----------

let rosterStudents = [];
let selectedStudent = null;
let selectedAvatar = '';

function renderRoster(students) {
  if (!rosterList) return;
  if (!Array.isArray(students) || students.length === 0) {
    rosterList.replaceChildren(
      el('li', {}, el('p', { class: 'notice', text: 'No learner cards yet. Ask your teacher for help.' }))
    );
    return;
  }

  const items = students.map((student) => {
    const button = el('button', {
      class: 'profile-card name-only-card',
      type: 'button',
      'aria-pressed': 'false',
    }, [
      el('span', { class: 'profile-name', text: student.name }),
      el('span', { class: 'profile-pick-label', text: 'Tap to start' }),
    ]);
    button.addEventListener('click', () => {
      selectedStudent = student;
      selectedAvatar = '';
      for (const card of rosterList.querySelectorAll('.profile-card')) {
        const selected = card === button;
        card.setAttribute('aria-pressed', String(selected));
        card.setAttribute('aria-current', String(selected));
        card.classList.toggle('is-selected', selected);
      }
      if (selectedStudentPrompt) selectedStudentPrompt.textContent = `Hi ${student.name}! Pick your character.`;
      if (changeStudentBtn) changeStudentBtn.hidden = false;
      if (enterClassroomButton) enterClassroomButton.disabled = true;
      showStudentMessage('', 'info');
      if (rosterStep) rosterStep.hidden = true;
      if (characterStep) characterStep.hidden = false;
      renderCharacterGrid();
      characterHeading?.focus();
    });
    return el('li', {}, button);
  });
  rosterList.replaceChildren(...items);
}

function selectCharacterCard(card) {
  if (!characterGrid || !card) return;
  const avatarId = card.dataset.avatarId || '';
  if (!avatarId) return;
  selectedAvatar = avatarId;
  for (const choice of characterGrid.querySelectorAll('.character-choice')) {
    const selected = choice === card;
    choice.setAttribute('aria-pressed', String(selected));
    choice.setAttribute('aria-current', String(selected));
    choice.classList.toggle('is-selected', selected);
  }
  if (enterClassroomButton) enterClassroomButton.disabled = false;
  showStudentMessage('', 'info');
}

function renderCharacterGrid() {
  if (!characterGrid) return;
  const choices = AVATARS.map((avatar) => {
    const button = el('button', {
      class: 'profile-card character-choice',
      type: 'button',
      'data-avatar-id': avatar.id,
      'aria-label': avatar.label,
      'aria-pressed': 'false',
      'aria-current': 'false',
    }, [
      el('span', { class: 'profile-pic' }, renderVisual(getAvatarVisualSpec(avatar.id), 72)),
      el('span', { class: 'profile-name', text: avatar.label }),
    ]);
    const listenButton = createListenButton(avatar.label, 'Listen', {
      compact: true,
      ariaLabel: `Listen to ${avatar.label}`,
    });
    return el('div', { class: 'option-wrap' }, [button, listenButton]);
  });
  characterGrid.replaceChildren(...choices);
}

if (characterGrid) {
  characterGrid.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const card = target?.closest('.character-choice');
    if (!card || !characterGrid.contains(card)) return;
    selectCharacterCard(card);
  });
}

function showDirectCharacterSelection() {
  selectedStudent = null;
  selectedAvatar = '';
  if (rosterStep) rosterStep.hidden = true;
  if (changeStudentBtn) changeStudentBtn.hidden = true;
  if (selectedStudentPrompt) selectedStudentPrompt.textContent = 'Pick your character!';
  if (enterClassroomButton) enterClassroomButton.disabled = true;
  if (characterStep) characterStep.hidden = false;
  renderCharacterGrid();
}

function showNameFirstStep(students, { hideHelp = false } = {}) {
  rosterStudents = students.slice().sort((a, b) => a.name.localeCompare(b.name));
  if (studentEntryHelp) {
    if (hideHelp) studentEntryHelp.hidden = true;
    else {
      studentEntryHelp.hidden = false;
      studentEntryHelp.textContent = 'Tap your name!';
    }
  }
  renderRoster(rosterStudents);
  if (rosterStep) rosterStep.hidden = false;
  if (characterStep) characterStep.hidden = true;
  rosterHeading?.focus();
}

async function prepareStudentEntry() {
  if (adultRole) return;
  try {
    if (!isSupabaseConfigured()) {
      if (studentEntryHelp) studentEntryHelp.textContent = 'Ask your teacher to set up the classroom on this device.';
      return;
    }
    const session = await getSession();
    let teacherSession = false;
    if (session) {
      let profile;
      try {
        profile = await getMyProfile();
      } catch {
        profile = typeof ensureMyProfile === "function" ? await ensureMyProfile(null) : null;
      }
      if (profile?.account_role === 'teacher') {
        teacherSession = true;
        const students = await listAccessibleStudents();
        const ownedActive = students.filter((student) => student.is_active && student.owner_id === session.user.id);
        if (ownedActive.length) {
          showNameFirstStep(ownedActive, { hideHelp: true });
          return;
        }
      }
    }

    if (!teacherSession && typeof listPublicStudentRoster === "function") {
      const publicRoster = await listPublicStudentRoster();
      if (Array.isArray(publicRoster) && publicRoster.length > 0) {
        showNameFirstStep(publicRoster);
        return;
      }
    }

    if (studentEntryHelp) studentEntryHelp.textContent = 'Pick your character!';
    showDirectCharacterSelection();
  } catch (error) {
    console.error("Could not load student character login.", error);
    if (studentEntryHelp) studentEntryHelp.textContent = "Ask your teacher to check sign-in setup on this device.";
    showStudentMessage("We couldn't open the class. Please try again.", 'gentle');
  }
}

if (enterClassroomButton) {
  enterClassroomButton.addEventListener('click', async () => {
    if (!selectedAvatar) return;
    enterClassroomButton.disabled = true;
    showStudentMessage('Opening...', 'info');
    try {
      if (selectedStudent) {
        const session = await getSession().catch(() => null);
        if (session?.user?.id && typeof beginStudentPractice === "function") {
          const profile = await getMyProfile().catch(() => null);
          if (profile?.account_role === 'teacher' || profile?.account_role === 'parent') {
            await beginStudentPractice({ ...selectedStudent, avatar: selectedAvatar });
          } else {
            await beginStudentPracticeByStudentAndAvatar(selectedStudent.id, selectedAvatar);
          }
        } else if (typeof beginStudentPracticeByStudentAndAvatar === "function") {
          await beginStudentPracticeByStudentAndAvatar(selectedStudent.id, selectedAvatar);
        } else {
          await beginStudentPractice({ ...selectedStudent, avatar: selectedAvatar });
        }
      } else {
        await beginStudentPracticeByCharacter(selectedAvatar);
      }
      window.location.href = 'activities.html';
    } catch (error) {
      console.error('Could not start the student session.', error);
      enterClassroomButton.disabled = false;
      showStudentMessage(
        error?.message || "We couldn't open your learning space. Please try again.",
        'gentle'
      );
    }
  });
}

if (changeStudentBtn) {
  changeStudentBtn.addEventListener('click', () => {
    selectedStudent = null;
    selectedAvatar = '';
    if (enterClassroomButton) enterClassroomButton.disabled = true;
    if (characterStep) characterStep.hidden = true;
    if (rosterStep) rosterStep.hidden = false;
    showStudentMessage('', 'info');
    rosterHeading?.focus();
  });
}

prepareStudentEntry();
