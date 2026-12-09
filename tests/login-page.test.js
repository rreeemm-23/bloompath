import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function renderLoginPage() {
  document.body.innerHTML = `
    <div id="login-mascot-slot"></div>
    <h1 id="login-title"></h1>
    <p id="student-session-message"></p>
    <section id="student-panel">
      <form id="classroom-code-form">
        <input id="classroom-code">
        <button id="find-classroom-btn" type="submit" disabled>Continue</button>
      </form>
      <button id="classroom-mode-toggle" type="button">ABC letters</button>
      <span id="keypad-caption"></span>
      <div id="classroom-number-pad">
        ${"23456789".split("").map((key) => `<button type="button" data-code-key="${key}">${key}</button>`).join("")}
      </div>
      <button id="classroom-backspace" type="button"></button>
      <button id="classroom-clear" type="button"></button>
      <div id="classroom-letter-pad" hidden></div>
      <div id="roster-step" hidden>
        <h2 id="roster-heading" tabindex="-1"></h2>
        <ul id="roster-list"></ul>
        <button id="change-classroom-btn"></button>
      </div>
      <div id="secret-object-step" hidden>
        <h2 id="secret-heading" tabindex="-1"></h2>
        <p id="selected-student-prompt"></p>
        <div id="secret-object-grid"></div>
        <button id="change-student-btn"></button>
        <button id="continue-student-btn" disabled></button>
      </div>
      <p id="student-login-message"></p>
    </section>
    <section id="adult-panel" hidden>
      <h2 id="adult-title"></h2>
      <form id="adult-auth-form">
        <input id="adult-email" type="email">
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

  it("requires the classroom code and gives a friendly message when sign-in is unavailable", async () => {
    await loadLoginPage();

    expect(document.getElementById("student-panel").hidden).toBe(false);
    expect(document.getElementById("adult-panel").hidden).toBe(true);
    expect(document.getElementById("profile-form")).toBeNull();

    document.getElementById("classroom-code").value = "ABCDEFGHJK";
    document.getElementById("classroom-code-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.getElementById("student-login-message").textContent).toMatch(/ask your teacher for help signing in/i);
  });

  it("surfaces invalid Supabase configuration without an uncaught login error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.doMock("../js/supabase.js", () => ({
      isSupabaseConfigured: () => {
        throw new Error("VITE_SUPABASE_URL must use HTTPS.");
      },
    }));
    await loadLoginPage();

    document.getElementById("classroom-code").value = "ABCD234567";
    document.getElementById("classroom-code").dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("classroom-code-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.getElementById("student-login-message").textContent)
      .toMatch(/sign-in service is not configured correctly/i);
    expect(console.error).toHaveBeenCalledWith(
      "Could not validate the Supabase classroom configuration.",
      expect.any(Error)
    );
  });

  it("provides an on-screen number and letter keypad with backspace and clear", async () => {
    await loadLoginPage();

    const input = document.getElementById("classroom-code");
    expect([...document.querySelectorAll("#classroom-number-pad [data-code-key]")].map((button) => button.dataset.codeKey))
      .toEqual(["2", "3", "4", "5", "6", "7", "8", "9"]);
    for (const key of "2345") {
      document.querySelector(`#classroom-number-pad [data-code-key="${key}"]`).click();
    }
    document.getElementById("classroom-mode-toggle").click();
    for (const key of "ABCDEF") {
      document.querySelector(`#classroom-letter-pad [data-code-key="${key}"]`).click();
    }

    expect(input.value).toBe("2345ABCDEF");
    expect(document.getElementById("find-classroom-btn").disabled).toBe(false);
    document.getElementById("classroom-backspace").click();
    expect(input.value).toBe("2345ABCDE");
    expect(document.getElementById("find-classroom-btn").disabled).toBe(true);

    document.getElementById("classroom-clear").click();
    expect(input.value).toBe("");
    input.value = "01IO";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.value).toBe("");
  });

  it("keeps the full classroom, profile, secret-picture, continue flow", async () => {
    const lookupClassroomRoster = vi.fn().mockResolvedValue([
      { id: "student-1", name: "Mia", avatar: "happy-bunny" },
    ]);
    const loginStudentWithSecret = vi.fn().mockResolvedValue({});
    vi.doMock("../js/supabase.js", () => ({ isSupabaseConfigured: () => true }));
    vi.doMock("../js/auth.js", () => ({
      getSession: vi.fn().mockResolvedValue(null),
      registerAdult: vi.fn(),
      signIn: vi.fn(),
      signOut: vi.fn(),
      updatePassword: vi.fn(),
    }));
    vi.doMock("../js/students.js", () => ({
      clearActiveStudent: vi.fn(),
      endStudentPractice: vi.fn(),
      getActiveStudentId: () => null,
      loginStudentWithSecret,
      lookupClassroomRoster,
    }));
    await loadLoginPage();

    const input = document.getElementById("classroom-code");
    document.getElementById("classroom-mode-toggle").click();
    for (const key of "ABCD") document.querySelector(`#classroom-letter-pad [data-code-key="${key}"]`).click();
    document.getElementById("classroom-mode-toggle").click();
    for (const key of "234567") document.querySelector(`#classroom-number-pad [data-code-key="${key}"]`).click();
    document.getElementById("classroom-code-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lookupClassroomRoster).toHaveBeenCalledWith("ABCD234567");
    expect(input.disabled).toBe(true);
    expect(document.getElementById("roster-step").hidden).toBe(false);
    document.querySelector("#roster-list .profile-card").click();
    expect(document.getElementById("secret-object-step").hidden).toBe(false);
    expect(document.querySelectorAll("#secret-object-grid .secret-object-card")).toHaveLength(12);

    document.querySelector("#secret-object-grid .secret-object-card").click();
    expect(document.getElementById("continue-student-btn").disabled).toBe(false);
    expect(loginStudentWithSecret).not.toHaveBeenCalled();
    document.getElementById("continue-student-btn").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loginStudentWithSecret).toHaveBeenCalledWith({
      classroomCode: "ABCD234567",
      studentId: "student-1",
      secretObject: "apple",
    });
  });

  it("uses the email identifier for teacher signup and keeps backend errors friendly", async () => {
    const registerAdult = vi.fn().mockResolvedValue({ session: null });
    const signIn = vi.fn().mockRejectedValue(new Error("Internal database connection string"));
    vi.doMock("../js/supabase.js", () => ({ isSupabaseConfigured: () => true }));
    vi.doMock("../js/auth.js", () => ({
      getSession: vi.fn().mockResolvedValue(null),
      registerAdult,
      signIn,
      signOut: vi.fn(),
      updatePassword: vi.fn(),
    }));
    vi.doMock("../js/students.js", () => ({
      clearActiveStudent: vi.fn(),
      endStudentPractice: vi.fn(),
      getActiveStudentId: () => null,
      loginStudentWithSecret: vi.fn(),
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
      getMyProfile,
      getSession: vi.fn().mockResolvedValue(null),
      registerAdult: vi.fn(),
      signIn: vi.fn().mockResolvedValue({ user: { id: "teacher-id" } }),
      signOut: vi.fn(),
      updatePassword: vi.fn(),
    }));
    vi.doMock("../js/students.js", () => ({
      clearActiveStudent: vi.fn(),
      endStudentPractice: vi.fn(),
      getActiveStudentId: () => null,
      loginStudentWithSecret: vi.fn(),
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

    expect(document.getElementById("classroom-number-pad")).not.toBeNull();
    expect(document.getElementById("adult-auth-form")).not.toBeNull();
    expect(document.getElementById("profile-form")).toBeNull();
  });

  it("lets a parent create an account before a classroom relationship is available", async () => {
    window.history.replaceState({}, "", "?role=parent");
    await loadLoginPage();

    expect(document.getElementById("student-panel").hidden).toBe(true);
    expect(document.getElementById("adult-panel").hidden).toBe(false);
    expect(document.getElementById("login-title").textContent).toBe("Parent Login");
    expect(document.getElementById("adult-role-help")).toBeNull();
    expect(document.getElementById("adult-register").hidden).toBe(false);
    expect(document.getElementById("adult-login").hidden).toBe(false);
    expect(document.getElementById("adult-reset-password")).toBeNull();
    expect([...document.querySelectorAll("#adult-auth-form button:not([hidden])")]).toHaveLength(2);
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
