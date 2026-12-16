import { el, renderVisual, shuffle, createFeedback, renderProgressPath, triggerRightAnswerCelebration } from "../ui.js";
import { createListenButton } from "../speech.js";
import { playAnswerFeedback } from "../answer-feedback.js";

export function start(activity, ctx) {
  if (!Array.isArray(activity.pairs) || activity.pairs.length === 0) {
    ctx.stage.replaceChildren(el("p", { class: "notice", text: "This game has no cards yet." }));
    return;
  }
  const total = activity.pairs.length;

  // Two cards for every pair, then shuffled
  const deck = [];
  activity.pairs.forEach((pair, pairId) => {
    deck.push({ pair, pairId }, { pair, pairId });
  });
  const cards = shuffle(deck).map((card, i) => ({
    ...card,
    number: i + 1,
    faceUp: false,
    matched: false,
    button: el("button", { class: "memory-card", type: "button" }),
  }));

  let first = null;   // first card turned in the current turn
  let second = null;  // second card (only kept when they do not match)
  let locked = false; // true while a wrong pair is showing
  let turns = 0;
  let matchedPairs = 0;
  const matchedResponses = [];

  const progressSlot = el("div");
  const turnsText = el("p", { class: "step-count", text: "Turns: 0" });
  const feedback = createFeedback();
  const feedbackListenSlot = el("div", { class: "feedback-listen-slot" });
  const hideButton = el("button", {
    class: "btn",
    type: "button",
    hidden: "",
    text: "Turn the cards back over",
  });
  const grid = el("div", { class: "card-grid" });

  function updateProgressPath() {
    progressSlot.replaceChildren(renderProgressPath(total, matchedPairs));
  }

  function updateFeedback(text, kind) {
    feedback.show(text, kind);
    playAnswerFeedback(kind);
    const listenMsg = createListenButton(text, "Listen", { compact: true });
    if (listenMsg) feedbackListenSlot.replaceChildren(listenMsg);
    else feedbackListenSlot.replaceChildren();
  }

  for (const card of cards) {
    paint(card);
    card.button.addEventListener("click", () => flip(card));
    grid.append(card.button);
  }

  hideButton.addEventListener("click", () => {
    first.faceUp = false;
    second.faceUp = false;
    paint(first);
    paint(second);
    const returnTo = first.button;
    first = null;
    second = null;
    locked = false;
    hideButton.hidden = true;
    ctx.setMascotMood?.("curious");
    updateFeedback("Let's try again! Pick a card.", "info");
    returnTo.focus();
  });

  updateProgressPath();
  ctx.stage.replaceChildren(
    progressSlot,
    turnsText,
    el("div", { class: "feedback-row" }, [feedback.element, feedbackListenSlot]),
    hideButton,
    grid
  );
  updateFeedback("Turn over a card to begin.", "info");

  // Draws a card face up or face down
  function paint(card) {
    const button = card.button;
    const showFace = card.faceUp || card.matched;
    button.replaceChildren();
    button.classList.toggle("face-up", showFace);
    button.classList.toggle("matched", card.matched);

    if (showFace) {
      button.append(
        el("span", { class: "option-visual" }, renderVisual(card.pair.visual, 56)),
        el("span", { class: "option-label", text: card.pair.label })
      );
      if (card.matched) button.append(el("span", { class: "option-mark", text: "★ Matched" }));
      button.setAttribute(
        "aria-label",
        `Card ${card.number}: ${card.pair.label}${card.matched ? ", matched" : ""}`
      );
    } else {
      button.append(el("span", { class: "card-back", "aria-hidden": "true", text: "?" }));
      button.setAttribute("aria-label", `Card ${card.number}, face down. Turn it over.`);
    }
  }

  function flip(card) {
    if (locked || card.faceUp || card.matched) return;

    card.faceUp = true;
    paint(card);

    if (!first) {
      first = card;
      ctx.setMascotMood?.("curious");
      updateFeedback(`You turned ${card.pair.label}. Now pick one more card.`, "info");
      return;
    }

    turns += 1;
    turnsText.textContent = `Turns: ${turns}`;

    if (first.pairId === card.pairId) {
      first.matched = true;
      card.matched = true;
      paint(first);
      paint(card);
      triggerRightAnswerCelebration(first.button);
      triggerRightAnswerCelebration(card.button);
      first = null;
      matchedPairs += 1;
      matchedResponses.push({ matched: card.pair.label });
      updateProgressPath();
      ctx.setMascotMood?.("cheering");

      if (matchedPairs === total) {
        updateFeedback("Wonderful! You found every pair!", "good");
        ctx.finish({
          correct: total,
          total,
          turns,
          responses: matchedResponses,
          message: `You found all ${total} pairs in ${turns} turns.`,
        });
      } else {
        updateFeedback(`Yay! You matched ${card.pair.label}!`, "good");
      }
    } else {
      second = card;
      locked = true;
      ctx.setMascotMood?.("encouraging");
      updateFeedback(
        `You found ${first.pair.label} and ${card.pair.label}. That's okay! Turn them back over to try again.`,
        "gentle"
      );
      hideButton.hidden = false;
      hideButton.focus();
    }
  }
}
