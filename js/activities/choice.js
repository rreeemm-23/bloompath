import { el, renderVisual, shuffle, pick, createFeedback, renderProgressPath, triggerRightAnswerCelebration } from "../ui.js";
import { createListenButton } from "../speech.js";
import { playAnswerFeedback } from "../answer-feedback.js";

const PRAISE = [
  "Yay! You did it!",
  "Awesome job!",
  "Hooray! That's right!",
  "Woohoo! Well done!",
];

// activity: { questions: [...] }
// ctx:      { stage, finish, setMascotMood, checkAnswer? }
export function start(activity, ctx) {
  const questions = activity.questions;
  if (!Array.isArray(questions) || questions.length === 0) {
    ctx.stage.replaceChildren(el("p", { class: "notice", text: "This game has no questions yet." }));
    return;
  }

  let index = 0;
  let firstTryCount = 0;
  const responses = [];

  showQuestion(false);

  function showQuestion(moveFocus) {
    ctx.setMascotMood?.("curious");
    const question = questions[index];
    const hasServerCheck = typeof ctx.checkAnswer === "function";
    const hasLocalAnswer = Number.isInteger(question.answer) && Boolean(question.options?.[question.answer]);

    if (!hasServerCheck && !hasLocalAnswer) {
      ctx.stage.replaceChildren(el("p", { class: "notice", text: "This question is missing its answer check." }));
      return;
    }

    const isLast = index === questions.length - 1;
    const feedback = createFeedback();
    let hadMistake = false;
    let answered = false;
    let checking = false;

    const parts = [
      renderProgressPath(questions.length, index),
      el("p", { class: "step-count", text: `Question ${index + 1} of ${questions.length}` }),
    ];
    const heading = el("h2", { class: "question-prompt", tabindex: "-1", text: question.prompt });
    parts.push(heading);

    const listen = createListenButton(question.speak || question.prompt, "Listen to the question");
    if (listen) parts.push(listen);

    if (question.visual) {
      parts.push(
        el(
          "div",
          { class: "question-visual", role: "img", "aria-label": question.visualLabel || "A picture for this question" },
          renderVisual(question.visual, 96)
        )
      );
    }

    const indexedOptions = question.options.map((option, serverIndex) => ({ option, serverIndex }));
    const grid = el("div", { class: "option-grid" + ((question.largeLabels ?? activity.largeLabels) ? " big-labels" : "") });
    const buttons = [];

    for (const { option, serverIndex } of shuffle(indexedOptions)) {
      const button = el("button", { class: "option", type: "button" }, [
        el("span", { class: "option-visual" }, renderVisual(option.visual, 56)),
        el("span", { class: "option-label", text: option.label }),
      ]);
      button.addEventListener("click", () => choose(serverIndex, button));
      buttons.push(button);

      const listenOption = createListenButton(option.label, "Listen", {
        compact: true,
        ariaLabel: `Listen to ${option.label}`,
      });
      grid.append(el("div", { class: "option-wrap" }, [button, listenOption]));
    }

    const nextButton = el("button", {
      class: "btn",
      type: "button",
      hidden: "",
      text: isLast ? "See my star!" : "Next question",
    });
    const hintButton = el("button", {
      class: "btn secondary",
      type: "button",
      "data-buddy-hint": "",
      text: "Show me a hint",
    });
    hintButton.addEventListener("click", () => {
      const hint = question.hint || "Look at the picture and compare the choices.";
      updateFeedback(`Hint: ${hint}`, "info");
      ctx.onHint?.(hint);
    });
    nextButton.addEventListener("click", () => {
      if (isLast) {
        ctx.stage.replaceChildren();
        ctx.finish({
          correct: firstTryCount,
          total: questions.length,
          responses,
          message: `You got ${firstTryCount} out of ${questions.length} right on the first try.`,
        });
      } else {
        index += 1;
        showQuestion(true);
      }
    });

    const feedbackListenSlot = el("div", { class: "feedback-listen-slot" });

    function updateFeedback(text, kind) {
      feedback.show(text, kind);
      playAnswerFeedback(kind);
      const listenMsg = createListenButton(text, "Listen", { compact: true });
      if (listenMsg) feedbackListenSlot.replaceChildren(listenMsg);
      else feedbackListenSlot.replaceChildren();
    }

    function applySelectionResult(selectedIndex, button, isCorrect) {
      if (isCorrect) {
        answered = true;
        hintButton.hidden = true;
        if (!hadMistake) firstTryCount += 1;
        responses[index] = { selectedIndex, firstTry: !hadMistake };

        button.classList.add("correct");
        button.append(el("span", { class: "option-mark", text: "★ Yes!" }));
        triggerRightAnswerCelebration(button);
        for (const other of buttons) {
          if (other !== button) other.setAttribute("aria-disabled", "true");
        }
        ctx.setMascotMood?.("cheering");
        updateFeedback(pick(PRAISE), "good");
        nextButton.hidden = false;
        nextButton.focus();
      } else {
        hadMistake = true;
        button.classList.add("tried");
        button.setAttribute("aria-disabled", "true");
        button.append(el("span", { class: "option-mark", text: "Try another" }));
        ctx.setMascotMood?.("encouraging");
        const hintMessage = question.hint ? `That's okay. Hint: ${question.hint}` : "That's okay. Let's try again!";
        updateFeedback(hintMessage, "gentle");
      }
    }

    function choose(selectedIndex, button) {
      if (answered || checking || button.getAttribute("aria-disabled") === "true") return;

      if (!hasServerCheck) {
        applySelectionResult(selectedIndex, button, selectedIndex === question.answer);
        return;
      }

      checking = true;
      const qIndex = Number.isInteger(question.questionIndex) ? question.questionIndex : index;
      Promise.resolve(ctx.checkAnswer(qIndex, { selectedIndex }))
        .then((isCorrect) => {
          checking = false;
          applySelectionResult(selectedIndex, button, Boolean(isCorrect));
        })
        .catch((error) => {
          checking = false;
          ctx.setMascotMood?.("encouraging");
          updateFeedback(error.message || "We could not check that answer right now. Please try again.", "gentle");
        });
    }

    ctx.stage.replaceChildren(
      ...parts,
      grid,
      el("div", { class: "feedback-row" }, [feedback.element, feedbackListenSlot]),
      el("div", { class: "stage-actions" }, [hintButton, nextButton])
    );

    if (moveFocus) heading.focus();
  }
}
