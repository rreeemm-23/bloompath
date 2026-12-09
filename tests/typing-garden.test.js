import { beforeEach, describe, expect, it, vi } from "vitest";
import { playAnswerFeedback } from "../js/answer-feedback.js";
import { start, normalizeTypingAnswer } from "../js/activities/typing-garden.js";

vi.mock("../js/answer-feedback.js", () => ({ playAnswerFeedback: vi.fn() }));

function createContext() {
  const stage = document.createElement("section");
  return {
    stage,
    finish: vi.fn(),
    setMascotMood: vi.fn(),
  };
}

function createActivity({ letters = ["A", "B"], words = ["CAT"] } = {}) {
  return {
    letters,
    words: words.map((word) => ({
      word,
      visualLabel: `${word.toLowerCase()} picture`,
      visual: { type: "icon", name: "book" },
    })),
  };
}

function typeAnswer(context, value) {
  const input = context.stage.querySelector("input.typing-answer");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input;
}

function checkAnswer(context) {
  context.stage.querySelector("form").dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true })
  );
}

function buttonByText(context, text) {
  return [...context.stage.querySelectorAll("button")].find((button) => button.textContent === text);
}

describe("Typing Garden", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("normalizes case and surrounding whitespace without accepting extra characters", () => {
    expect(normalizeTypingAnswer("  cAt ")).toBe("CAT");
    expect(normalizeTypingAnswer("CAT!")).not.toBe("CAT");
  });

  it("allows an incorrect attempt and lowercase retry, then tracks local progress", () => {
    const context = createContext();
    start(createActivity(), context);

    typeAnswer(context, "B");
    checkAnswer(context);
    expect(playAnswerFeedback).toHaveBeenCalledWith("gentle");
    expect(context.stage.querySelector('[role="status"]').textContent).toBe("Almost there. Try again!");
    expect(context.finish).not.toHaveBeenCalled();

    typeAnswer(context, "a");
    checkAnswer(context);
    expect(playAnswerFeedback).toHaveBeenCalledWith("good");
    buttonByText(context, "Next letter").click();

    typeAnswer(context, "b");
    checkAnswer(context);
    buttonByText(context, "Finish Letter Garden").click();
    buttonByText(context, "Finish Typing Garden").click();

    expect(context.finish).toHaveBeenCalledWith(
      expect.objectContaining({ correct: 1, total: 2, turns: 3 })
    );
    const saved = JSON.parse(localStorage.getItem("bloompath.typingGarden.sessions"));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual(expect.objectContaining({
      lettersPractised: 2,
      wordsPractised: 0,
      correctAttempts: 2,
      totalAttempts: 3,
      accuracy: 67,
    }));
  });

  it("supports on-screen letter entry and can hide the keyboard for physical typing", () => {
    const context = createContext();
    start(createActivity({ letters: ["A"] }), context);

    expect(context.stage.querySelector("#typing-onscreen-keyboard").hidden).toBe(false);
    expect(context.stage.querySelector('[data-mode="letters"]').getAttribute("aria-pressed")).toBe("true");
    expect(context.stage.querySelector("input.typing-answer").getAttribute("aria-label")).toBe("Type the letter A");
    expect(context.stage.querySelector("#typing-onscreen-keyboard").getAttribute("aria-label")).toBe("On-screen keyboard");
    context.stage.querySelector('[aria-label="Type A"]').click();
    expect(context.stage.querySelector("input.typing-answer").value).toBe("A");
    checkAnswer(context);
    expect(context.stage.querySelector('[data-focus="next"]')).not.toBeNull();

    buttonByText(context, "Finish Letter Garden").click();
    buttonByText(context, "Try Word Garden").click();
    buttonByText(context, "Hide on-screen keyboard").click();
    expect(context.stage.querySelector("#typing-onscreen-keyboard").hidden).toBe(true);
    expect(context.stage.querySelector("input.typing-answer").getAttribute("inputmode")).toBe("text");
  });

  it("accepts lowercase word answers, retries errors, and exposes the picture label", () => {
    const context = createContext();
    start(createActivity({ letters: ["A"] }), context);
    buttonByText(context, "Word Garden").click();

    expect(context.stage.querySelector('[role="img"]').getAttribute("aria-label")).toBe("cat picture");
    typeAnswer(context, "DOG");
    checkAnswer(context);
    expect(context.stage.querySelector('[role="status"]').textContent).toBe("Almost there. Try again!");

    typeAnswer(context, "cat");
    checkAnswer(context);
    buttonByText(context, "Finish Word Garden").click();
    buttonByText(context, "Finish Typing Garden").click();

    expect(context.finish).toHaveBeenCalledWith(
      expect.objectContaining({ correct: 0, total: 1, turns: 2 })
    );
    const saved = JSON.parse(localStorage.getItem("bloompath.typingGarden.sessions"));
    expect(saved[0]).toEqual(expect.objectContaining({
      lettersPractised: 0,
      wordsPractised: 1,
      correctAttempts: 1,
      totalAttempts: 2,
      accuracy: 50,
    }));
  });
});
