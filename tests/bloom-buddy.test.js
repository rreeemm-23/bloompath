import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

class MockSpeechSynthesisUtterance {
  constructor(text) {
    this.text = text;
  }
}

const synthesis = {
  speaking: false,
  pending: false,
  getVoices: () => [],
  speak: vi.fn(),
  cancel: vi.fn(),
  addEventListener: vi.fn(),
};

let originalSynthesis;
let originalUtterance;
let mountBloomBuddy;
let mountBloomBuddySidePanel;
let publishBuddyAdultContext;
let renderBloom;

beforeAll(async () => {
  originalSynthesis = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
  originalUtterance = Object.getOwnPropertyDescriptor(window, "SpeechSynthesisUtterance");
  Object.defineProperty(window, "speechSynthesis", {
    configurable: true,
    value: synthesis,
  });
  Object.defineProperty(window, "SpeechSynthesisUtterance", {
    configurable: true,
    value: MockSpeechSynthesisUtterance,
  });
  vi.stubGlobal("SpeechSynthesisUtterance", MockSpeechSynthesisUtterance);
  vi.doMock("../js/reviews.js", () => ({
    listStudentMessages: vi.fn().mockResolvedValue([
      {
        id: "msg-1",
        student_id: "student-1",
        sender_id: "teacher-1",
        sender_role: "teacher",
        sender_name_snapshot: "Ms. Lee",
        body: "Mia had a wonderful day!",
        created_at: "2026-12-16T10:00:00Z",
      },
    ]),
    sendStudentMessage: vi.fn().mockResolvedValue({}),
    subscribeToStudentMessages: vi.fn().mockReturnValue(() => {}),
  }));

  ({ mountBloomBuddy, mountBloomBuddySidePanel, publishBuddyAdultContext } = await import("../js/bloom-buddy.js"));
  ({ renderBloom } = await import("../js/mascot.js"));
});

afterAll(() => {
  vi.unstubAllGlobals();
  if (originalSynthesis) {
    Object.defineProperty(window, "speechSynthesis", originalSynthesis);
  } else {
    delete window.speechSynthesis;
  }
  if (originalUtterance) {
    Object.defineProperty(window, "SpeechSynthesisUtterance", originalUtterance);
  } else {
    delete window.SpeechSynthesisUtterance;
  }
});

beforeEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  synthesis.speak.mockClear();
  synthesis.cancel.mockClear();
});

describe("Bloom Buddy", () => {
  it("does not mount the floating widget when no active student practice session exists", () => {
    expect(mountBloomBuddy()).toBeNull();
    expect(document.getElementById("bloom-buddy-widget")).toBeNull();
  });

  it("renders the goblin mascot SVG cleanly", () => {
    const mascot = renderBloom("happy", 96);

    expect(mascot.classList.contains("bloom-mascot")).toBe(true);
    expect(mascot.getAttribute("aria-hidden")).toBe("true");
    expect(mascot.querySelector(".bloom-ear")).not.toBeNull();
    expect(mascot.querySelector(".bloom-hat-leaf")).not.toBeNull();
    expect(mascot.querySelector(".bloom-flower-center")).not.toBeNull();
  });

  it("mounts strictly as a Parent-Teacher side communication panel without encouraging popups", async () => {
    const sideContainer = document.createElement("aside");
    document.body.append(sideContainer);
    const panel = mountBloomBuddySidePanel(sideContainer);
    expect(panel).not.toBeNull();
    expect(sideContainer.querySelector(".bloom-buddy-greeting")).toBeNull();
    expect(sideContainer.querySelector(".bloom-buddy-choice")).toBeNull();

    publishBuddyAdultContext({
      role: "teacher",
      students: [
        { id: "student-1", name: "Mia", is_active: true },
        { id: "student-2", name: "Leo", is_active: true },
      ],
      selectedStudentId: "student-1",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sideContainer.querySelector(".bloom-buddy-adult-chat").hidden).toBe(false);
    expect(sideContainer.querySelector("#bloom-buddy-student-select").value).toBe("student-1");
    expect(sideContainer.querySelector(".bloom-buddy-adult-thread").textContent).toContain("Mia had a wonderful day!");

    sideContainer.querySelector("#bloom-buddy-character-toggle").click();
    expect(sideContainer.querySelector("#bloom-buddy-student-picker").hidden).toBe(false);
    const pickerBtns = sideContainer.querySelectorAll(".bloom-buddy-picker-btn");
    expect(pickerBtns).toHaveLength(2);
    pickerBtns[1].click();
    expect(sideContainer.querySelector("#bloom-buddy-student-select").value).toBe("student-2");
  });
});
