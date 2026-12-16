import { el, renderVisual, shuffle, pick, createFeedback, renderProgressPath, triggerRightAnswerCelebration } from "../ui.js";
import { createListenButton } from "../speech.js";
import { playAnswerFeedback } from "../answer-feedback.js";

const PRAISE = [
  "Yay! You did it!",
  "Awesome! Next one!",
  "Woohoo! That's right!",
];

export function start(activity, ctx) {
  const steps = activity.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    ctx.stage.replaceChildren(el("p", { class: "notice", text: "This game has no steps yet." }));
    return;
  }

  const hasServerCheck = typeof ctx.checkAnswer === "function";
  const feedback = createFeedback();
  const feedbackListenSlot = el("div", { class: "feedback-listen-slot" });

  function updateFeedback(text, kind) {
    feedback.show(text, kind);
    playAnswerFeedback(kind);
    const listenMsg = createListenButton(text, "Listen", { compact: true });
    if (listenMsg) feedbackListenSlot.replaceChildren(listenMsg);
    else feedbackListenSlot.replaceChildren();
  }

  const placed = [];
  const responses = [];
  let remaining = shuffle(steps);
  let triedThisStep = new Set();
  let firstTryCount = 0;
  let mistakeThisStep = false;
  let checking = false;

  draw(false);

  function draw(moveFocus) {
    const position = placed.length;
    const finished = remaining.length === 0;
    if (!finished) ctx.setMascotMood?.("curious");

    let promptText;
    if (finished) promptText = "Your steps in order:";
    else if (position === 0) promptText = "What happens first?";
    else if (remaining.length === 1) promptText = "What happens last?";
    else promptText = "What happens next?";

    const parts = [renderProgressPath(steps.length, placed.length)];
    if (!finished) {
      parts.push(el("p", { class: "step-count", text: `Step ${position + 1} of ${steps.length}` }));
    }
    parts.push(el("h2", { class: "question-prompt", tabindex: "-1", text: promptText }));

    if (!finished) {
      const listen = createListenButton(promptText, "Listen to the question");
      if (listen) parts.push(listen);
    }

    if (placed.length > 0) {
      const done = el("ol", { class: "order-done", "aria-label": "Steps in order so far" });
      for (const step of placed) {
        done.append(
          el("li", {}, [renderVisual(step.visual, 36), el("span", { text: step.label })])
        );
      }
      parts.push(done);
    }

    const buttons = [];
    if (!finished) {
      const grid = el("div", { class: "option-grid" });
      for (const step of remaining) {
        const tried = triedThisStep.has(step);
        const button = el(
          "button",
          {
            class: tried ? "option tried" : "option",
            type: "button",
            "aria-disabled": tried ? "true" : null,
          },
          [
            el("span", { class: "option-visual" }, renderVisual(step.visual, 56)),
            el("span", { class: "option-label", text: step.label }),
            tried ? el("span", { class: "option-mark", text: "Try another" }) : null,
          ]
        );
        button.addEventListener("click", () => choose(step, button));
        buttons.push(button);

        const listenStep = createListenButton(step.label, "Listen", {
          compact: true,
          ariaLabel: `Listen to ${step.label}`,
        });
        grid.append(el("div", { class: "option-wrap" }, [button, listenStep]));
      }
      parts.push(grid);
      parts.push(el("div", { class: "feedback-row" }, [feedback.element, feedbackListenSlot]));
    }

    ctx.stage.replaceChildren(...parts);

    if (moveFocus && buttons.length > 0) buttons[0].focus();
  }

  function applyOrderResult(step, button, isCorrect) {
    if (isCorrect) {
      placed.push(step);
      responses.push({ label: step.label, firstTry: !mistakeThisStep });
      remaining = remaining.filter((s) => s !== step);
      triedThisStep = new Set();
      if (!mistakeThisStep) firstTryCount += 1;
      mistakeThisStep = false;
      ctx.setMascotMood?.("cheering");
      updateFeedback(pick(PRAISE), "good");
      draw(true);
      const lastDone = ctx.stage.querySelector(".order-done li:last-child");
      if (lastDone) triggerRightAnswerCelebration(lastDone);

      if (remaining.length === 0) {
        ctx.finish({
          correct: firstTryCount,
          total: steps.length,
          responses,
          message: `You put ${firstTryCount} out of ${steps.length} steps in order on the first try.`,
        });
      }
    } else {
      mistakeThisStep = true;
      triedThisStep.add(step);
      button.classList.add("tried");
      button.setAttribute("aria-disabled", "true");
      button.append(el("span", { class: "option-mark", text: "Try another" }));
      ctx.setMascotMood?.("encouraging");
      updateFeedback(
        placed.length === 0
          ? "That's okay. Let's try again! Think about what happens first."
          : "That's okay. Let's try again! Think about what comes next.",
        "gentle"
      );
    }
  }

  function choose(step, button) {
    if (checking || button.getAttribute("aria-disabled") === "true") return;

    if (!hasServerCheck) {
      applyOrderResult(step, button, steps.indexOf(step) === placed.length);
      return;
    }

    checking = true;
    Promise.resolve(ctx.checkAnswer(placed.length, { label: step.label }))
      .then((isCorrect) => {
        checking = false;
        applyOrderResult(step, button, Boolean(isCorrect));
      })
      .catch((error) => {
        checking = false;
        ctx.setMascotMood?.("encouraging");
        updateFeedback(error.message || "We could not check that step right now. Please try again.", "gentle");
      });
  }
}
