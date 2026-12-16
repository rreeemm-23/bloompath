import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("../js/students.js");
  vi.doUnmock("../js/supabase.js");
  vi.resetModules();
  document.body.replaceChildren();
  window.history.replaceState({}, "", "/");
});

describe("Bloom Buddy student chat", () => {
  it("sends the active practice capability and current activity to the Edge Function", async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { message: "Look at one coin at a time." },
      error: null,
    });
    vi.doMock("../js/students.js", () => ({
      getActiveStudentId: () => "f6bc9042-877d-493d-8788-5ea35be4dd95",
      getPracticeToken: () => "a".repeat(64),
    }));
    vi.doMock("../js/supabase.js", () => ({
      requireSupabase: () => ({ functions: { invoke } }),
    }));
    window.history.replaceState({}, "", "/pages/activity.html?id=counting-coins");
    const { mountBloomBuddy } = await import("../js/bloom-buddy.js");

    const root = mountBloomBuddy();
    expect(root.querySelector(".bloom-buddy-chat-form").hidden).toBe(false);
    const input = root.querySelector("#bloom-buddy-question");
    input.value = "Can I have a hint?";
    root.querySelector(".bloom-buddy-chat-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(invoke).toHaveBeenCalledWith("bloom-buddy", {
      body: expect.objectContaining({
        studentId: "f6bc9042-877d-493d-8788-5ea35be4dd95",
        practiceToken: "a".repeat(64),
        activityId: "counting-coins",
        messages: [{ role: "user", content: "Can I have a hint?" }],
      }),
    });
    expect(root.querySelector(".bloom-buddy-history").textContent)
      .toContain("Look at one coin at a time.");
  });
});
