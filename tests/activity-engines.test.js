import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playAnswerFeedback } from "../js/answer-feedback.js";
import { start as startChoice } from "../js/activities/choice.js";
import { start as startOrder } from "../js/activities/order.js";
import { start as startPairs } from "../js/activities/pairs.js";

vi.mock("../js/answer-feedback.js", () => ({ playAnswerFeedback: vi.fn() }));

function createContext() {
  const stage = document.createElement("section");
  return {
    stage,
    finish: vi.fn(),
    setMascotMood: vi.fn(),
  };
}

function optionButton(stage, label) {
  return [...stage.querySelectorAll("button.option")].find(
    (button) => button.querySelector(".option-label")?.textContent === label
  );
}

describe("choice activity", () => {
  let context;

  beforeEach(() => {
    context = createContext();
    vi.clearAllMocks();
  });

  it("marks incorrect answers, permits a retry, and counts only first-try answers", () => {
    const activity = {
      type: "choice",
      questions: [
        {
          prompt: "Pick A",
          options: [{ label: "A" }, { label: "B" }],
          answer: 0,
        },
        {
          prompt: "Pick C",
          options: [{ label: "C" }, { label: "D" }],
          answer: 0,
        },
      ],
    };

    startChoice(activity, context);

    const wrong = optionButton(context.stage, "B");
    wrong.click();
    expect(playAnswerFeedback).toHaveBeenCalledWith("gentle");
    expect(wrong.getAttribute("aria-disabled")).toBe("true");
    expect(context.stage.querySelector(".feedback").textContent).toContain("That's okay");
    expect(context.finish).not.toHaveBeenCalled();

    optionButton(context.stage, "A").click();
    expect(playAnswerFeedback).toHaveBeenCalledWith("good");
    const next = [...context.stage.querySelectorAll("button")].find((button) => button.textContent === "Next question");
    expect(next.hidden).toBe(false);
    next.click();

    optionButton(context.stage, "C").click();
    const finish = [...context.stage.querySelectorAll("button")].find((button) => button.textContent === "See my star!");
    finish.click();

    expect(context.finish).toHaveBeenCalledWith(
      expect.objectContaining({ correct: 1, total: 2 })
    );
  });

  it("offers a non-answer hint and sends it to the activity helper", () => {
    const onHint = vi.fn();
    const context = { ...createContext(), onHint };
    startChoice({
      type: "choice",
      questions: [{
        prompt: "Find the flower.",
        hint: "Look for the picture with petals.",
        options: [{ label: "Leaf" }, { label: "Flower" }],
        answer: 1,
      }],
    }, context);

    context.stage.querySelector("[data-buddy-hint]").click();

    expect(context.stage.querySelector(".feedback").textContent).toContain("Look for the picture with petals.");
    expect(onHint).toHaveBeenCalledWith("Look for the picture with petals.");
    expect(optionButton(context.stage, "Flower").getAttribute("aria-disabled")).toBeNull();
  });
});

describe("ordering activity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("prevents retrying a wrong step and completes in the specified order", () => {
    const context = createContext();
    const activity = {
      type: "order",
      steps: [{ label: "First" }, { label: "Second" }, { label: "Third" }],
    };

    startOrder(activity, context);

    const wrong = optionButton(context.stage, "Second");
    wrong.click();
    expect(playAnswerFeedback).toHaveBeenCalledWith("gentle");
    expect(wrong.getAttribute("aria-disabled")).toBe("true");
    expect(context.finish).not.toHaveBeenCalled();

    optionButton(context.stage, "First").click();
    expect(playAnswerFeedback).toHaveBeenCalledWith("good");
    expect(context.stage.querySelector(".order-done").textContent).toContain("First");
    optionButton(context.stage, "Second").click();
    optionButton(context.stage, "Third").click();

    expect(context.finish).toHaveBeenCalledWith(
      expect.objectContaining({ correct: 2, total: 3 })
    );
  });
});

describe("matching-pairs activity", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Math, "random").mockReturnValue(0);
  });

  it("locks on a mismatch until cards are turned back over", () => {
    const context = createContext();
    startPairs(
      { type: "pairs", pairs: [{ label: "A" }, { label: "B" }] },
      context
    );

    const cards = [...context.stage.querySelectorAll(".memory-card")];
    cards[0].click();
    cards[1].click();
    expect(playAnswerFeedback).toHaveBeenCalledWith("gentle");

    const turnBack = [...context.stage.querySelectorAll("button")].find(
      (button) => button.textContent === "Turn the cards back over"
    );
    expect(turnBack.hidden).toBe(false);
    expect(context.finish).not.toHaveBeenCalled();

    const thirdCard = cards[2];
    thirdCard.click();
    expect(thirdCard.getAttribute("aria-label")).toContain("face down");

    turnBack.click();
    expect(turnBack.hidden).toBe(true);
    expect(cards[0].getAttribute("aria-label")).toContain("face down");
    expect(cards[1].getAttribute("aria-label")).toContain("face down");
  });

  it("finishes only after every pair is matched", () => {
    const context = createContext();
    startPairs(
      { type: "pairs", pairs: [{ label: "A" }, { label: "B" }] },
      context
    );

    const cards = [...context.stage.querySelectorAll(".memory-card")];
    cards[0].click();
    cards[3].click();
    expect(context.finish).not.toHaveBeenCalled();

    cards[1].click();
    cards[2].click();
    expect(playAnswerFeedback).toHaveBeenCalledWith("good");
    expect(context.finish).toHaveBeenCalledWith(
      expect.objectContaining({ correct: 2, total: 2, turns: 2 })
    );
  });
});
