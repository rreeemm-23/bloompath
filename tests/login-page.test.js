import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function renderLoginPage() {
  document.body.innerHTML = `
    <div id="login-mascot-slot"></div>
    <h1 id="login-title"></h1>
    <p id="student-session-message"></p>
    <section id="student-panel">
      <p id="student-entry-help"></p>
      <div id="roster-step" hidden>
        <h2 id="roster-heading" tabindex="-1"></h2>
        <ul id="roster-list"></ul>
      </div>
      <div id="student-character-step" hidden>
        <h2 id="student-character-heading" tabindex="-1"></h2>
        <p id="selected-student-prompt"></p>
        <div id="student-character-grid"></div>
        <button id="change-student-btn"></button>
        <button id="enter-classroom-btn" disabled></button>
      </div>
      <p id="student-login-message"></p>
    </section>
    <section id="adult-panel" hidden>
      <h2 id="adult-title"></h2>
      <form id="adult-auth-form">
        <input id="adult-email" type="text">
        <input id="adult-password" type="password">
        <button id="adult-login" type="submit"></button>
        <button id="adult-register" type="button"></button>
      </form>
      <p id="auth-message"></p>
      <div id="password-recovery" hidden><input id="adult-new-password"><button id="adult-save-password"></button></div>
    </section>
  `;
}

async function loadLoginPage() {
  await import("../js/login-page.js");
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("role-based login page", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "");
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "?role=student");
    renderLoginPage();
  });

  afterEach(() => {
    vi.doUnmock("../js/auth.js");
    vi.doUnmock("../js/students.js");
    vi.doUnmock("../js/supabase.js");
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("asks for teacher-supervised setup when no teacher is signed in", async () => {
    await loadLoginPage();

    expect(document.getElementById("student-panel").hidden).toBe(false);
    expect(document.getElementById("adult-panel").hidden).toBe(true);
    expect(document.getElementById("profile-form")).toBeNull();

    expect(document.getElementById("student-entry-help").textContent).toMatch(/ask your teacher to set up/i);
    expect(document.getElementById("teacher-login-link")).toBeNull();
  });

  it("surfaces invalid Supabase configuration as a friendly teacher message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.doMock("../js/supabase.js", () => ({
      isSupabaseConfigured: () => {
        throw new Error("VITE_SUPABASE_URL must use HTTPS.");
      },
    }));
    await loadLoginPage();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.getElementById("student-entry-help").textContent)
      .toMatch(/ask your teacher to check sign-in setup/i);
    expect(console.error).toHaveBeenCalledWith(
      "Could not load student character login.",
      expect.any(Error)
    );
  });

  it("offers only name and character choices inside the signed-in teacher's class", async () => {
    const beginStudentPractice = vi.fn().mockResolvedValue({});
    vi.doMock("../js/supabase.js", () => ({ isSupabaseConfigured: () => true }));
    vi.doMock("../js/auth.js", () => ({
      ensureMyProfile: vi.fn(),
      getSession: vi.fn().mockResolvedValue({ user: { id: "teacher-id" } }),
      getMyProfile: vi.fn().mockResolvedValue({ account_role: "teacher" }),
      registerAdult: vi.fn(),
      signIn: vi.fn(),
      updatePassword: vi.fn(),
    }));
    vi.doMock("../js/students.js", () => ({
      clearActiveStudent: vi.fn(),
      beginStudentPractice,
      beginStudentPracticeByCharacter: vi.fn(),
      beginStudentPracticeByStudentAndAvatar: vi.fn(),
      endStudentPractice: vi.fn(),
      getActiveStudentId: () => null,
      listAccessibleStudents: vi.fn().mockResolvedValue([
        { id: "student-1", name: "Mia", avatar: "happy-bunny", owner_id: "teacher-id", is_active: true },
        { id: "other-student", name: "Alex", owner_id: "other-teacher", is_active: true },
      ]),
      listPublicStudentRoster: vi.fn(),
    }));
    await loadLoginPage();

    expect(document.getElementById("roster-step").hidden).toBe(false);
    expect(document.querySelectorAll("#roster-list .profile-card")).toHaveLength(1);
    expect(document.querySelector("#roster-list .profile-card .profile-pic")).toBeNull();
    expect(document.querySelector("#roster-list").textContent).toContain("Mia");
    expect(document.querySelector("#roster-list").textContent).not.toContain("Alex");
    expect(document.querySelector("#student-panel").textContent).not.toMatch(/classroom code|password|secret picture/i);
    document.querySelector("#roster-list .profile-card").click();
    expect(document.getElementById("student-character-step").hidden).toBe(false);
    const choices = document.querySelectorAll("#student-character-grid .character-choice");
    expect(choices).toHaveLength(6);

    choices[0].querySelector(".profile-pic").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(choices[0].classList.contains("is-selected")).toBe(true);
    expect(choices[0].getAttribute("aria-pressed")).toBe("true");
    expect(choices[0].getAttribute("aria-current")).toBe("true");
    expect(document.getElementById("enter-classroom-btn").disabled).toBe(false);

    choices[1].click();
    expect(choices[0].classList.contains("is-selected")).toBe(false);
    expect(choices[0].getAttribute("aria-pressed")).toBe("false");
    expect(choices[1].classList.contains("is-selected")).toBe(true);
    expect(choices[1].getAttribute("aria-pressed")).toBe("true");
    expect(choices[1].getAttribute("aria-current")).toBe("true");
    expect(document.getElementById("enter-classroom-btn").disabled).toBe(false);

    document.getElementById("enter-classroom-btn").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(beginStudentPractice).toHaveBeenCalledWith(expect.objectContaining({
      id: "student-1",
      name: "Mia",
      avatar: choices[1].dataset.avatarId,
    }));
  });

  it("removes standalone classroom codes and secret-picture prompts", async () => {
    await loadLoginPage();
    expect(document.getElementById("classroom-code")).toBeNull();
    expect(document.getElementById("secret-object-grid")).toBeNull();
    expect(document.getElementById("roster-step").hidden).toBe(true);
  });

  it("uses the email identifier for teacher signup and keeps backend errors friendly", async () => {
    const registerAdult = vi.fn().mockResolvedValue({ session: null });
    const signIn = vi.fn().mockRejectedValue(new Error("Internal database connection string"));
    vi.doMock("../js/supabase.js", () => ({ isSupabaseConfigured: () => true }));
    vi.doMock("../js/auth.js", () => ({
      ensureMyProfile: vi.fn(),
      getSession: vi.fn().mockResolvedValue(null),
      registerAdult,
      signIn,
      signOut: vi.fn(),
      updatePassword: vi.fn(),
    }));
    vi.doMock("../js/students.js", () => ({
      clearActiveStudent: vi.fn(),
      beginStudentPractice: vi.fn(),
      beginStudentPracticeWithCode: vi.fn(),
      endStudentPractice: vi.fn(),
      getActiveStudentId: () => null,
      listAccessibleStudents: vi.fn(),
      lookupClassroomRoster: vi.fn(),
    }));
    window.history.replaceState({}, "", "?role=teacher");
    await loadLoginPage();

    document.getElementById("adult-email").value = "teacher@example.org";
    document.getElementById("adult-password").value = "a-secure-password";
    document.getElementById("adult-register").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(registerAdult).toHaveBeenCalledWith({
      email: "teacher@example.org",
      fullName: "teacher",
      password: "a-secure-password",
    });

    expect(document.getElementById("auth-message").textContent).toMatch(/account was created/i);
    expect(document.getElementById("auth-message").textContent).not.toMatch(/administrator|approval code/i);

    document.getElementById("adult-auth-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signIn).toHaveBeenCalledWith("teacher@example.org", "a-secure-password");
    expect(document.getElementById("auth-message").textContent).toMatch(/check your email and password/i);
    expect(document.getElementById("auth-message").textContent).not.toContain("Internal database");
  });

  it("routes by the saved Supabase profile role instead of the login URL role", async () => {
    const getMyProfile = vi.fn().mockResolvedValue({
      id: "teacher-id",
      account_role: "teacher",
    });
    vi.doMock("../js/supabase.js", () => ({ isSupabaseConfigured: () => true }));
    vi.doMock("../js/auth.js", () => ({
      ensureMyProfile: vi.fn(),
      getMyProfile,
      getSession: vi.fn().mockResolvedValue(null),
      registerAdult: vi.fn(),
      signIn: vi.fn().mockResolvedValue({ user: { id: "teacher-id" } }),
      signOut: vi.fn(),
      updatePassword: vi.fn(),
    }));
    vi.doMock("../js/students.js", () => ({
      clearActiveStudent: vi.fn(),
      beginStudentPractice: vi.fn(),
      beginStudentPracticeWithCode: vi.fn(),
      endStudentPractice: vi.fn(),
      getActiveStudentId: () => null,
      listAccessibleStudents: vi.fn(),
      lookupClassroomRoster: vi.fn(),
    }));
    window.history.replaceState({}, "", "?role=parent");
    await loadLoginPage();

    document.getElementById("adult-email").value = "teacher@example.test";
    document.getElementById("adult-password").value = "a-secure-password";
    document.getElementById("adult-auth-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getMyProfile).toHaveBeenCalledOnce();
    expect(window.location.href).toContain("dashboard.html?role=teacher");
  });

  it("only exposes student classroom access on the student screen", async () => {
    await loadLoginPage();

    expect(document.getElementById("roster-step")).not.toBeNull();
    expect(document.getElementById("student-character-step")).not.toBeNull();
    expect(document.getElementById("classroom-code")).toBeNull();
    expect(document.getElementById("adult-auth-form")).not.toBeNull();
    expect(document.getElementById("profile-form")).toBeNull();
  });

  it("removes parent sign-up and only exposes teacher-issued sign-in on ?role=parent", async () => {
    window.history.replaceState({}, "", "?role=parent");
    await loadLoginPage();

    expect(document.getElementById("student-panel").hidden).toBe(true);
    expect(document.getElementById("adult-panel").hidden).toBe(false);
    expect(document.getElementById("login-title").textContent).toBe("Parent Login");
    expect(document.getElementById("adult-role-help")).toBeNull();
    expect(document.getElementById("adult-register")).toBeNull();
    expect(document.getElementById("adult-login").hidden).toBe(false);
    expect(document.getElementById("adult-reset-password")).toBeNull();
    expect([...document.querySelectorAll("#adult-auth-form button:not([hidden])")]).toHaveLength(1);
  });

  it("shows learner names first without avatars, then lets standalone students pick a character to enter", async () => {
    const beginStudentPracticeByStudentAndAvatar = vi.fn().mockResolvedValue({});
    vi.doMock("../js/supabase.js", () => ({ isSupabaseConfigured: () => true }));
    vi.doMock("../js/auth.js", () => ({
      ensureMyProfile: vi.fn(),
      getMyProfile: vi.fn(),
      getSession: vi.fn().mockResolvedValue(null),
      registerAdult: vi.fn(),
      signIn: vi.fn(),
      updatePassword: vi.fn(),
    }));
    vi.doMock("../js/students.js", () => ({
      clearActiveStudent: vi.fn(),
      beginStudentPractice: vi.fn(),
      beginStudentPracticeByCharacter: vi.fn(),
      beginStudentPracticeByStudentAndAvatar,
      endStudentPractice: vi.fn(),
      getActiveStudentId: () => null,
      listAccessibleStudents: vi.fn(),
      listPublicStudentRoster: vi.fn().mockResolvedValue([
        { id: "student-1", name: "Mia" },
        { id: "student-2", name: "Leo" },
      ]),
    }));
    await loadLoginPage();

    expect(document.getElementById("student-entry-code")).toBeNull();
    expect(document.getElementById("roster-step").hidden).toBe(false);
    expect(document.getElementById("student-character-step").hidden).toBe(true);
    const nameCards = document.querySelectorAll("#roster-list .profile-card");
    expect(nameCards).toHaveLength(2);
    expect(document.querySelector("#roster-list .profile-pic")).toBeNull();
    nameCards[0].click();

    expect(document.getElementById("roster-step").hidden).toBe(true);
    expect(document.getElementById("student-character-step").hidden).toBe(false);
    const choices = document.querySelectorAll("#student-character-grid .character-choice");
    expect(choices).toHaveLength(6);
    choices[2].click();
    expect(document.getElementById("enter-classroom-btn").disabled).toBe(false);
    document.getElementById("enter-classroom-btn").click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(beginStudentPracticeByStudentAndAvatar).toHaveBeenCalledWith(
      "student-2",
      choices[2].dataset.avatarId
    );
  });

  it("allows teacher registration without an approval workflow", async () => {
    window.history.replaceState({}, "", "?role=teacher");
    await loadLoginPage();

    expect(document.getElementById("student-panel").hidden).toBe(true);
    expect(document.getElementById("adult-panel").hidden).toBe(false);
    expect(document.getElementById("login-title").textContent).toBe("Teacher Login");
    expect(document.getElementById("adult-role-help")).toBeNull();
    expect(document.getElementById("adult-register").hidden).toBe(false);
    expect(document.getElementById("adult-reset-password")).toBeNull();
    expect([...document.querySelectorAll("#adult-auth-form button:not([hidden])")]).toHaveLength(2);
  });
});
