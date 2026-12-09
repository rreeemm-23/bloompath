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
let publishBuddyMessage;
let publishBuddyNotifications;
let renderBloom;
let createListenButton;
let loadSettings;
let saveSettings;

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

  ({ mountBloomBuddy, publishBuddyMessage, publishBuddyNotifications } = await import("../js/bloom-buddy.js"));
  ({ renderBloom } = await import("../js/mascot.js"));
  ({ createListenButton } = await import("../js/speech.js"));
  ({ loadSettings, saveSettings } = await import("../js/settings.js"));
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
  saveSettings(loadSettings());
  synthesis.speak.mockClear();
  synthesis.cancel.mockClear();
});

describe("Bloom Buddy", () => {
  it("welcomes without auto-speaking and opens an accessible chat panel", () => {
    const root = mountBloomBuddy();
    const toggle = root.querySelector(".bloom-buddy-toggle");

    expect(root.querySelector(".bloom-buddy-greeting").textContent).toContain("I'm Bloom Buddy");
    const mascotHosts = [
      root.querySelector(".bloom-buddy-greeting-avatar"),
      root.querySelector(".bloom-buddy-avatar"),
      root.querySelector(".bloom-buddy-toggle"),
    ];
    expect(mascotHosts.every((host) => host.querySelector(".bloom-ear"))).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(synthesis.speak).not.toHaveBeenCalled();

    toggle.click();
    expect(root.querySelector(".bloom-buddy-panel").hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(root.querySelector(".bloom-buddy-message").getAttribute("aria-live")).toBe("polite");
  });

  it("keeps the home role cards clear while keeping Bloom Buddy available", () => {
    const roleSelection = document.createElement("section");
    roleSelection.className = "role-selection";
    document.body.append(roleSelection);

    const root = mountBloomBuddy();
    const greeting = root.querySelector(".bloom-buddy-greeting");
    const toggle = root.querySelector(".bloom-buddy-toggle");

    expect(greeting.hidden).toBe(true);
    toggle.click();
    expect(root.querySelector(".bloom-buddy-panel").hidden).toBe(false);
    root.querySelector(".bloom-buddy-close").click();
    expect(greeting.hidden).toBe(true);
  });

  it("renders the goblin's signature features as decorative SVG", () => {
    const mascot = renderBloom("happy", 96);

    expect(mascot.classList.contains("bloom-mascot")).toBe(true);
    expect(mascot.getAttribute("aria-hidden")).toBe("true");
    expect(mascot.querySelector(".bloom-ear")).not.toBeNull();
    expect(mascot.querySelector(".bloom-hat-leaf")).not.toBeNull();
    expect(mascot.querySelector(".bloom-flower-center")).not.toBeNull();
    expect(mascot.querySelector(".bloom-cheek")).not.toBeNull();
    expect(mascot.querySelector(".bloom-eye")).not.toBeNull();
  });

  it("speaks only after a response or repeat button is activated", () => {
    const root = mountBloomBuddy();
    root.querySelector(".bloom-buddy-toggle").click();

    const success = [...root.querySelectorAll(".bloom-buddy-choice")]
      .find((button) => button.textContent === "I did it!");
    success.click();
    expect(root.querySelector(".bloom-buddy-message").textContent).toBe("Yay! You did it!");
    expect(synthesis.speak).toHaveBeenCalledTimes(1);
    expect(synthesis.speak.mock.calls[0][0].text).toBe("Yay!  You did it!");

    root.querySelector(".bloom-buddy-controls button").click();
    expect(synthesis.speak).toHaveBeenCalledTimes(2);

    const retry = [...root.querySelectorAll(".bloom-buddy-choice")]
      .find((button) => button.textContent === "Let's try again");
    retry.click();
    expect(root.querySelector(".bloom-buddy-message").textContent).toBe("Let's try again!");

    const cheer = [...root.querySelectorAll(".bloom-buddy-choice")]
      .find((button) => button.textContent === "Cheer me on");
    cheer.click();
    expect(root.querySelector(".bloom-buddy-message").textContent).toBe("You're doing great!");
    expect(synthesis.speak).toHaveBeenCalledTimes(4);
  });

  it("mutes and restores speech, including the activity instruction speaker button", () => {
    saveSettings({ ...loadSettings(), sound: "off" });
    const instructionButton = createListenButton("Choose a game.", "Listen to instructions");
    expect(instructionButton).not.toBeNull();
    expect(instructionButton.disabled).toBe(true);

    const root = mountBloomBuddy();
    const muteButton = root.querySelector(".bloom-buddy-controls button:last-child");
    expect(muteButton.textContent).toBe("Turn voice on");
    muteButton.click();
    expect(loadSettings().sound).toBe("on");
    expect(instructionButton.disabled).toBe(false);

    instructionButton.click();
    expect(synthesis.speak).toHaveBeenCalledTimes(1);
    expect(synthesis.speak.mock.calls[0][0].text).toBe("Choose a game.");

    muteButton.click();
    expect(loadSettings().sound).toBe("off");
    expect(root.querySelector(".bloom-buddy-controls button:first-child").disabled).toBe(true);
    expect(synthesis.cancel).toHaveBeenCalled();
  });

  it("reads activity instructions, activates an existing hint, and announces updates without auto-speaking", () => {
    const instructions = document.createElement("p");
    instructions.id = "activity-instruction";
    instructions.textContent = "Find the matching flower.";
    const stage = document.createElement("section");
    stage.id = "stage";
    const hint = document.createElement("button");
    hint.textContent = "Show me a hint";
    hint.addEventListener("click", () => { hint.dataset.used = "true"; });
    stage.append(hint);
    document.body.append(instructions, stage);

    const root = mountBloomBuddy();
    root.querySelector(".bloom-buddy-listen-instructions").click();
    expect(root.querySelector(".bloom-buddy-message").textContent).toBe("Find the matching flower.");
    expect(synthesis.speak).toHaveBeenCalledTimes(1);

    root.querySelector(".bloom-buddy-show-hint").click();
    expect(hint.dataset.used).toBe("true");

    synthesis.speak.mockClear();
    publishBuddyMessage("Great effort!", "cheering");
    expect(root.querySelector(".bloom-buddy-message").textContent).toBe("Great effort!");
    expect(synthesis.speak).not.toHaveBeenCalled();

    const openUpdate = vi.fn();
    window.addEventListener("bloompath:open-notification", openUpdate);
    publishBuddyNotifications(2, "A new review is ready.");
    expect(root.querySelector(".bloom-buddy-toggle").textContent).toContain("(2)");
    expect(root.querySelector(".bloom-buddy-notification").hidden).toBe(false);
    root.querySelector(".bloom-buddy-notification").click();
    expect(openUpdate).toHaveBeenCalledTimes(1);
    window.removeEventListener("bloompath:open-notification", openUpdate);
  });

  it("closes on request and Escape without replaying the welcome", () => {
    const root = mountBloomBuddy();
    const toggle = root.querySelector(".bloom-buddy-toggle");
    toggle.click();
    root.querySelector(".bloom-buddy-close").click();
    expect(root.querySelector(".bloom-buddy-panel").hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    toggle.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(root.querySelector(".bloom-buddy-panel").hidden).toBe(true);
    expect(synthesis.speak).not.toHaveBeenCalled();
  });
});
