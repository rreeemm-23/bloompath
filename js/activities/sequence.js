import { el, renderVisual, shuffle, pick, createFeedback, renderProgressPath, triggerRightAnswerCelebration } from "../ui.js";
import { createListenButton } from "../speech.js";
import { playAnswerFeedback } from "../answer-feedback.js";

const PRAISE = [
  "Wonderful! You remembered!",
  "Great memory! Keep going!",
  "Yay! That matches the picture order!",
];

// Remember the Sequence: calm two-phase memory activity (zero countdown stress).
// Phase 1 ("show"): displays sequencePreview cards; learner taps "Hide pictures & start my turn".
// Phase 2 ("recall"): learner taps the pictured items back in exact order, with optional Peek hint.
export function start(activity, ctx) {
  const preview = Array.isArray(activity.sequencePreview) ? activity.sequencePreview : [];
  const rawChoices = Array.isArray(activity.choices) && activity.choices.length > 0
    ? activity.choices
    : preview;
  const localExpected = Array.isArray(activity.sequence)
    ? activity.sequence
    : preview.map((item) => item.label);

  if (preview.length === 0 || rawChoices.length === 0) {
    ctx.stage.replaceChildren(el("p", { class: "notice", text: "This memory sequence has no pictures yet." }));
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

  let phase = "show"; // "show" | "recall"
  let peeking = false;
  const chosen = [];
  let remainingChoices = shuffle(rawChoices);
  let triedThisStep = new Set();
  let mistakeThisStep = false;
  let firstTryCount = 0;
  let checking = false;

  draw(false);

  function draw(moveFocus) {
    if (phase === "show") {
      ctx.setMascotMood?.("curious");
      const sequenceText = preview.map((item) => item.label).join(", then ");
      const heading = el("h2", {
        class: "question-prompt",
        tabindex: "-1",
        text: "Look carefully and remember these pictures in order:",
      });
      const previewRow = el("ol", {
        class: "sequence-preview-list",
        "aria-label": "Pictures to remember in order",
      });
      preview.forEach((item, idx) => {
        previewRow.append(
          el("li", { class: "sequence-preview-card" }, [
            el("span", { class: "sequence-step-badge", text: String(idx + 1) }),
            renderVisual(item.visual, 64),
            el("span", { class: "sequence-step-label", text: item.label }),
          ])
        );
      });

      const listenSequence = createListenButton(
        `Remember these pictures in order: ${sequenceText}.`,
        "Listen to the order"
      );
      const readyButton = el("button", {
        class: "btn",
        type: "button",
        text: "Hide pictures & start my turn",
      });
      readyButton.addEventListener("click", () => {
        phase = "recall";
        peeking = false;
        updateFeedback("Now tap the first picture you saw!", "info");
        draw(true);
      });

      ctx.stage.replaceChildren(
        renderProgressPath(preview.length, 0),
        el("p", { class: "step-count", text: `Memorize ${preview.length} pictures (no rush!)` }),
        heading,
        listenSequence,
        previewRow,
        el("div", { class: "stage-actions" }, readyButton)
      );
      if (moveFocus) heading.focus();
      return;
    }

    const finished = chosen.length === preview.length;
    ctx.setMascotMood?.(finished ? "cheering" : "curious");

    const promptText = finished
      ? "You remembered the whole order!"
      : chosen.length === 0
        ? "Which picture was first?"
        : `Which picture was number ${chosen.length + 1}?`;

    const parts = [renderProgressPath(preview.length, chosen.length)];
    if (!finished) {
      parts.push(el("p", { class: "step-count", text: `Picture ${chosen.length + 1} of ${preview.length}` }));
    }
    const heading = el("h2", { class: "question-prompt", tabindex: "-1", text: promptText });
    parts.push(heading);

    if (!finished) {
      const listen = createListenButton(promptText, "Listen to the question");
      if (listen) parts.push(listen);
    }

    if (chosen.length > 0) {
      const done = el("ol", { class: "order-done", "aria-label": "Pictures remembered so far" });
      for (const item of chosen) {
        done.append(el("li", {}, [renderVisual(item.visual, 36), el("span", { text: item.label })]));
      }
      parts.push(done);
    }

    if (peeking && !finished) {
      const peekBox = el("div", { class: "sequence-peek-box" }, [
        el("p", { class: "hint-text", text: "Quick peek at the picture order:" }),
        el("div", { class: "visual-row" }, preview.map((item) => renderVisual(item.visual, 44))),
      ]);
      parts.push(peekBox);
    }

    const buttons = [];
    if (!finished) {
      const grid = el("div", { class: "option-grid" });
      for (const choice of remainingChoices) {
        const tried = triedThisStep.has(choice.label);
        const button = el(
          "button",
          {
            class: tried ? "option tried" : "option",
            type: "button",
            "aria-disabled": tried ? "true" : null,
          },
          [
            el("span", { class: "option-visual" }, renderVisual(choice.visual, 56)),
            el("span", { class: "option-label", text: choice.label }),
            tried ? el("span", { class: "option-mark", text: "Try another" }) : null,
          ]
        );
        button.addEventListener("click", () => choose(choice, button));
        buttons.push(button);

        const listenChoice = createListenButton(choice.label, "Listen", {
          compact: true,
          ariaLabel: `Listen to ${choice.label}`,
        });
        grid.append(el("div", { class: "option-wrap" }, [button, listenChoice]));
      }
      parts.push(grid);
      parts.push(el("div", { class: "feedback-row" }, [feedback.element, feedbackListenSlot]));

      const peekButton = el("button", {
        class: "btn secondary",
        type: "button",
        text: peeking ? "Hide peek" : "Peek at pictures again",
      });
      peekButton.addEventListener("click", () => {
        peeking = !peeking;
        draw(false);
      });
      parts.push(el("div", { class: "stage-actions" }, peekButton));
    }

    ctx.stage.replaceChildren(...parts);
    if (moveFocus && buttons.length > 0) buttons[0].focus();
  }

  function applySequenceResult(choice, button, isCorrect) {
    if (isCorrect) {
      chosen.push(choice);
      remainingChoices = remainingChoices.filter((item) => item.label !== choice.label);
      triedThisStep = new Set();
      peeking = false;
      if (!mistakeThisStep) firstTryCount += 1;
      mistakeThisStep = false;
      ctx.setMascotMood?.("cheering");
      updateFeedback(pick(PRAISE), "good");
      draw(true);
      const lastDone = ctx.stage.querySelector(".order-done li:last-child");
      if (lastDone) triggerRightAnswerCelebration(lastDone);

      if (chosen.length === preview.length) {
        ctx.finish({
          correct: firstTryCount,
          total: preview.length,
          responses: [{ sequence: chosen.map((item) => item.label) }],
          message: `You remembered ${firstTryCount} out of ${preview.length} pictures in order on the first try.`,
        });
      }
    } else {
      mistakeThisStep = true;
      triedThisStep.add(choice.label);
      button.classList.add("tried");
      button.setAttribute("aria-disabled", "true");
      button.append(el("span", { class: "option-mark", text: "Try another" }));
      ctx.setMascotMood?.("encouraging");
      updateFeedback("That's okay. Think about the picture order, or tap Peek at pictures again!", "gentle");
    }
  }

  function choose(choice, button) {
    if (checking || button.getAttribute("aria-disabled") === "true") return;

    if (!hasServerCheck) {
      applySequenceResult(choice, button, choice.label === localExpected[chosen.length]);
      return;
    }

    checking = true;
    Promise.resolve(ctx.checkAnswer(chosen.length, { label: choice.label }))
      .then((isCorrect) => {
        checking = false;
        applySequenceResult(choice, button, Boolean(isCorrect));
      })
      .catch((error) => {
        checking = false;
        ctx.setMascotMood?.("encouraging");
        updateFeedback(error.message || "We could not check that picture right now. Please try again.", "gentle");
      });
  }
}
