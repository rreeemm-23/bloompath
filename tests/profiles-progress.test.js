import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addProfile,
  clearAllProfiles,
  getActiveProfile,
  getProfiles,
  hasActiveProfileSession,
  removeProfile,
  setActiveProfile,
  clearActiveProfileSession,
} from "../js/profiles.js";
import {
  clearAllResults,
  getProfileStats,
  saveResult,
} from "../js/progress.js";

function createStorage(overrides = {}) {
  const values = new Map();
  return {
    clear() {
      values.clear();
    },
    getItem(key) {
      return values.get(String(key)) ?? null;
    },
    setItem(key, value) {
      values.set(String(key), String(value));
    },
    removeItem(key) {
      values.delete(String(key));
    },
    ...overrides,
  };
}

function createActiveProfile() {
  const result = addProfile("Progress learner", "happy-bunny");
  if (!result.profile || !setActiveProfile(result.profile.id)) {
    throw new Error("Could not create the local progress-test profile.");
  }
  return result.profile;
}

describe("profiles", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates, selects, and removes a profile", () => {
    const result = addProfile("  Sam   Learner ", "happy-bunny");
    expect(result.profile.name).toBe("Sam Learner");
    expect(getProfiles()).toHaveLength(1);

    setActiveProfile(result.profile.id);
    expect(getActiveProfile()).toEqual(result.profile);
    expect(removeProfile(result.profile.id)).toBe(false);
    expect(clearAllProfiles()).toBe(false);

    clearActiveProfileSession();
    expect(removeProfile(result.profile.id)).toBe(true);
    expect(getProfiles()).toEqual([]);
    expect(getActiveProfile()).toBeNull();
  });

  it("keeps a single active profile in shared browser storage until logout", () => {
    const first = addProfile("First", "happy-bunny").profile;
    const second = addProfile("Second", "sunny-owl").profile;
    expect(setActiveProfile(first.id)).toBe(true);
    expect(localStorage.getItem("bloompath.activeProfile.session")).toBe(first.id);
    expect(setActiveProfile(second.id)).toBe(false);
    expect(hasActiveProfileSession()).toBe(true);
    expect(clearActiveProfileSession()).toBe(true);
    expect(hasActiveProfileSession()).toBe(false);
    expect(setActiveProfile(second.id)).toBe(true);
  });

  it("migrates an existing tab-scoped student choice to shared browser storage", () => {
    const profile = addProfile("Sam", "happy-bunny").profile;
    sessionStorage.setItem("bloompath.activeProfile.session", profile.id);
    expect(getActiveProfile()).toEqual(profile);
    expect(localStorage.getItem("bloompath.activeProfile.session")).toBe(profile.id);
    expect(sessionStorage.getItem("bloompath.activeProfile.session")).toBeNull();
  });

  it("falls back safely from malformed profile data", () => {
    localStorage.setItem("bloompath.profiles", "{not-json");
    localStorage.setItem("bloompath.activeProfile", "missing-profile");

    expect(getProfiles()).toEqual([]);
    expect(getActiveProfile()).toBeNull();
    expect(addProfile("New player", "unknown-avatar").error).toMatch(/saved profiles/i);
    expect(localStorage.getItem("bloompath.profiles")).toBe("{not-json");
  });

  it("returns an error when profile persistence is blocked", () => {
    vi.stubGlobal("localStorage", createStorage({
      setItem() {
        throw new DOMException("Storage is full", "QuotaExceededError");
      },
    }));

    const result = addProfile("Sam", "happy-bunny");
    expect(result.error).toMatch(/would not let us save/i);
  });

  it("uses guest mode when reading the active profile throws", () => {
    vi.stubGlobal("localStorage", createStorage({
      getItem() {
        throw new DOMException("Storage is blocked", "SecurityError");
      },
    }));

    expect(getActiveProfile()).toBeNull();
  });

  it("reports failure when clearing profile storage is blocked", () => {
    vi.stubGlobal("localStorage", createStorage({
      removeItem() {
        throw new DOMException("Storage is blocked", "SecurityError");
      },
    }));

    expect(clearAllProfiles()).toBe(false);
  });

  it("does not remove a profile when its persistence write fails after logout", () => {
    const profile = addProfile("Sam", "happy-bunny").profile;
    setActiveProfile(profile.id);
    clearActiveProfileSession();
    const savedProfiles = localStorage.getItem("bloompath.profiles");
    const savedActive = localStorage.getItem("bloompath.activeProfile.session");
    const storage = createStorage({
      getItem(key) {
        return key === "bloompath.profiles" ? savedProfiles : savedActive;
      },
      setItem() {
        throw new DOMException("Storage is full", "QuotaExceededError");
      },
    });
    vi.stubGlobal("localStorage", storage);

    expect(removeProfile(profile.id)).toBe(false);
    expect(getProfiles()).toEqual([profile]);
    expect(getActiveProfile()).toBeNull();
  });

  it("does not change the active player when selecting a profile cannot be saved", () => {
    const current = addProfile("Current", "happy-bunny").profile;
    const next = addProfile("Next", "sunny-owl").profile;
    setActiveProfile(current.id);
    const savedProfiles = localStorage.getItem("bloompath.profiles");
    const savedActive = localStorage.getItem("bloompath.activeProfile.session");
    vi.stubGlobal("localStorage", createStorage({
      getItem(key) {
        return key === "bloompath.profiles" ? savedProfiles : savedActive;
      },
      setItem() {
        throw new DOMException("Storage is full", "QuotaExceededError");
      },
    }));

    expect(setActiveProfile(next.id)).toBe(false);
    expect(getActiveProfile()).toEqual(current);
  });

  it("does not remove an active profile before an explicit logout", () => {
    const profile = addProfile("Sam", "happy-bunny").profile;
    setActiveProfile(profile.id);
    expect(removeProfile(profile.id)).toBe(false);
    expect(getProfiles()).toEqual([profile]);
    expect(getActiveProfile()).toEqual(profile);
  });

  it("restores profiles when bulk profile cleanup fails partway through", () => {
    const profile = addProfile("Sam", "happy-bunny").profile;
    setActiveProfile(profile.id);
    clearActiveProfileSession();
    const values = {
      "bloompath.profiles": localStorage.getItem("bloompath.profiles"),
      "bloompath.activeProfile.session": localStorage.getItem("bloompath.activeProfile.session"),
    };
    vi.stubGlobal("localStorage", createStorage({
      getItem(key) {
        return values[key] ?? null;
      },
      removeItem(key) {
        if (key === "bloompath.activeProfile.session") {
          throw new DOMException("Storage is blocked", "SecurityError");
        }
        delete values[key];
      },
      setItem(key, value) {
        values[key] = String(value);
      },
    }));

    expect(clearAllProfiles()).toBe(false);
    expect(getProfiles()).toEqual([profile]);
    expect(getActiveProfile()).toBeNull();
  });
});

describe("progress", () => {
  let profile;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    profile = createActiveProfile();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists valid results and summarizes activity completion", async () => {
    expect(
      await saveResult({
        activityId: "find-the-letter",
        category: "academics",
        correct: 3,
        total: 4,
      })
    ).toBe(true);

    await expect(getProfileStats(profile.id)).resolves.toEqual({
      completedIds: new Set(["find-the-letter"]),
      stars: 1,
      totalRuns: 1,
    });
  });

  it("saves Typing Garden completion through the existing local progress API", async () => {
    await expect(saveResult({
      activityId: "typing-garden",
      category: "academics",
      correct: 5,
      total: 8,
      turns: 11,
    })).resolves.toBe(true);

    await expect(getProfileStats(profile.id)).resolves.toEqual({
      completedIds: new Set(["typing-garden"]),
      stars: 1,
      totalRuns: 1,
    });
    expect(JSON.parse(localStorage.getItem("bloompath.progress"))[0]).toEqual(
      expect.objectContaining({ activityId: "typing-garden", correct: 5, total: 8, turns: 11 })
    );
  });

  it("rejects invalid scores instead of persisting them", async () => {
    const saved = await saveResult({
      activityId: "find-the-letter",
      category: "academics",
      correct: -1,
      total: 4,
    });

    expect(saved).toBe(false);
    expect(localStorage.getItem("bloompath.progress")).toBeNull();
  });

  it.each([
    ["score above total", { correct: 5 }],
    ["zero total", { correct: 0, total: 0 }],
    ["negative total", { total: -1 }],
    ["fractional total", { total: 2.5 }],
    ["fractional score", { correct: 1.5 }],
    ["empty activity id", { activityId: " " }],
    ["empty category", { category: "" }],
    ["zero turns", { turns: 0 }],
    ["fractional turns", { turns: 1.5 }],
  ])("rejects %s without writing progress", async (_caseName, changes) => {
    const result = {
      activityId: "find-the-letter",
      category: "academics",
      correct: 2,
      total: 4,
      ...changes,
    };

    await expect(saveResult(result)).resolves.toBe(false);
    expect(localStorage.getItem("bloompath.progress")).toBeNull();
  });

  it("rejects non-object progress input", async () => {
    await expect(saveResult(null)).resolves.toBe(false);
    expect(localStorage.getItem("bloompath.progress")).toBeNull();
  });

  it("treats malformed stored result JSON as empty and can save new results", async () => {
    localStorage.setItem("bloompath.progress", "{not-json");

    await expect(getProfileStats(profile.id)).resolves.toEqual({
      completedIds: new Set(),
      stars: 0,
      totalRuns: 0,
    });
    await expect(
      saveResult({
        activityId: "count-the-objects",
        category: "academics",
        correct: 4,
        total: 4,
      })
    ).resolves.toBe(true);
    expect(JSON.parse(localStorage.getItem("bloompath.progress"))).toHaveLength(1);
  });

  it("returns failure when saving or clearing progress storage is blocked", async () => {
    vi.stubGlobal("localStorage", createStorage({
      setItem() {
        throw new DOMException("Storage is full", "QuotaExceededError");
      },
    }));
    await expect(
      saveResult({
        activityId: "find-the-letter",
        category: "academics",
        correct: 4,
        total: 4,
      })
    ).resolves.toBe(false);

    vi.stubGlobal("localStorage", createStorage({
      removeItem() {
        throw new DOMException("Storage is blocked", "SecurityError");
      },
    }));
    await expect(clearAllResults()).resolves.toBe(false);
  });
});
