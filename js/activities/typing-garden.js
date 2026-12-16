import { createListenButton } from "../speech.js";
import { playAnswerFeedback } from "../answer-feedback.js";
import { renderBloom } from "../mascot.js";
import { el, renderProgressPath, renderVisual, triggerRightAnswerCelebration } from "../ui.js";

const LOCAL_STATS_KEY = "bloompath.typingGarden.sessions";
const MAX_LOCAL_SESSIONS = 50;
const KEYBOARD_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function normalizeTypingAnswer(value) {
  return String(value ?? "").trim().toUpperCase();
}

function createMode(items) {
  return {
    items,
    index: 0,
    inputValue: "",
    attemptsThisPrompt: 0,
    hintLetter: "",
    firstTryCorrect: 0,
    responses: [],
    complete: false,
    solved: false,
  };
}

function saveLocalSession(session) {
  try {
    const stored = localStorage.getItem(LOCAL_STATS_KEY);
    const sessions = stored ? JSON.parse(stored) : [];
    if (!Array.isArray(sessions)) throw new TypeError("Typing Garden session data is not a list.");
    sessions.push(session);
    localStorage.setItem(LOCAL_STATS_KEY, JSON.stringify(sessions.slice(-MAX_LOCAL_SESSIONS)));
  } catch (error) {
    console.error("Could not save local Typing Garden practice details.", error);
  }
}

export function start(activity, ctx) {
  if (
    !Array.isArray(activity?.letters) ||
    activity.letters.length === 0 ||
    !Array.isArray(activity?.words) ||
    activity.words.length === 0
  ) {
    ctx.stage.replaceChildren(el("p", { class: "notice", text: "This garden is not ready yet." }));
    return;
  }

  const modes = {
    letters: createMode(activity.letters.map((letter) => ({ value: letter.toUpperCase() }))),
    words: createMode(activity.words.map((entry) => ({
      value: entry.word.toUpperCase(),
      visual: entry.visual,
      visualLabel: entry.visualLabel,
    }))),
  };
  const sessionStats = {
    lettersPractised: 0,
    wordsPractised: 0,
    correctAttempts: 0,
    totalAttempts: 0,
  };
  let activeMode = "letters";
  let keyboardVisible = true;
  let feedbackText = "";
  let feedbackKind = "info";
  let buddyMessage = "Let's grow a letter!";
  let buddyMood = "curious";
  let finished = false;

  function setBuddy(message, mood) {
    buddyMessage = message;
    buddyMood = mood;
    ctx.setMascotMood?.(mood);
  }

  function finishActivity() {
    if (finished) return;
    const completedModes = Object.values(modes).filter((mode) => mode.complete);
    if (completedModes.length === 0) return;

    finished = true;
    const total = completedModes.reduce((sum, mode) => sum + mode.items.length, 0);
    const correct = completedModes.reduce((sum, mode) => sum + mode.firstTryCorrect, 0);
    const accuracy = sessionStats.totalAttempts
      ? Math.round((sessionStats.correctAttempts / sessionStats.totalAttempts) * 100)
      : 0;
    const completedModeNames = Object.entries(modes)
      .filter(([, mode]) => mode.complete)
      .map(([name]) => name);
    const responses = completedModes.flatMap((mode) => mode.responses);

    saveLocalSession({
      modes: completedModeNames,
      lettersPractised: sessionStats.lettersPractised,
      wordsPractised: sessionStats.wordsPractised,
      correctAttempts: sessionStats.correctAttempts,
      totalAttempts: sessionStats.totalAttempts,
      accuracy,
      completedAt: new Date().toISOString(),
    });

    ctx.stage.replaceChildren();
    ctx.finish({
      correct,
      total,
      turns: sessionStats.totalAttempts,
      responses,
      message:
        `You practised ${sessionStats.lettersPractised} letters and ` +
        `${sessionStats.wordsPractised} words. Your answer accuracy was ${accuracy}%.`,
    });
  }

  function renderRound(focusTarget) {
    if (finished) return;
    const mode = modes[activeMode];
    const isWordMode = activeMode === "words";
    const modeTitle = isWordMode ? "Word Garden" : "Letter Garden";
    const prompt = mode.items[Math.min(mode.index, mode.items.length - 1)];
    const parts = [];

    const modeSwitch = el("div", { class: "typing-mode-switch", role: "group", "aria-label": "Choose a garden" });
    for (const [name, label] of [["letters", "Letter Garden"], ["words", "Word Garden"]]) {
      const button = el("button", {
        class: name === activeMode ? "btn typing-mode-btn" : "btn secondary typing-mode-btn",
        type: "button",
        "aria-pressed": name === activeMode ? "true" : "false",
        "data-mode": name,
        text: label,
      });
      button.addEventListener("click", () => {
        if (name === activeMode || finished) return;
        activeMode = name;
        feedbackText = "";
        feedbackKind = "info";
        setBuddy(name === "words" ? "Let's grow a word!" : "Let's grow a letter!", "curious");
        renderRound("mode");
      });
      modeSwitch.append(button);
    }
    parts.push(modeSwitch);

    const garden = el("section", {
      class: "typing-game-card",
      "aria-labelledby": "typing-garden-heading",
    });
    const heading = el("h2", {
      class: "typing-round-heading",
      id: "typing-garden-heading",
      "data-focus": "heading",
      tabindex: "-1",
      text: modeTitle,
    });

    const progressIndex = mode.complete ? mode.items.length : mode.index;
    const progress = el("div", { class: "typing-progress" }, [
      renderProgressPath(mode.items.length, progressIndex),
      el("p", {
        class: "step-count",
        text: mode.complete
          ? `${modeTitle} complete`
          : `${isWordMode ? "Word" : "Letter"} ${mode.index + 1} of ${mode.items.length}`,
      }),
    ]);

    const buddy = el("div", { class: "typing-buddy" }, [
      el("span", { class: "typing-buddy-avatar", "aria-hidden": "true" }, renderBloom(buddyMood, 60)),
      el("p", { class: "typing-buddy-message", text: buddyMessage }),
    ]);

    if (mode.complete) {
      const otherModeName = isWordMode ? "letters" : "words";
      const otherModeTitle = isWordMode ? "Letter Garden" : "Word Garden";
      const completedBoth = modes.letters.complete && modes.words.complete;
      const doneView = el("div", { class: "typing-complete-view" }, [
        el("span", { class: "typing-bloom-flower typing-bloom-flower-large", "aria-hidden": "true", text: "🌼" }),
        el("h3", {
          class: "typing-complete-title",
          text: completedBoth ? "Both gardens are blooming!" : `${modeTitle} is blooming!`,
        }),
        el("p", {
          text: completedBoth
            ? "You practised letters and words. What lovely work!"
            : `You practised ${sessionStats.lettersPractised} letters and ${sessionStats.wordsPractised} words so far.`,
        }),
        el("div", { class: "typing-actions" }, [
          !modes[otherModeName].complete
            ? el("button", {
                class: "btn secondary",
                type: "button",
                "data-focus": "other-mode",
                text: `Try ${otherModeTitle}`,
              })
            : null,
          el("button", {
            class: "btn",
            type: "button",
            "data-focus": "finish",
            text: "Finish Typing Garden",
          }),
        ]),
      ]);

      doneView.querySelector('[data-focus="other-mode"]')?.addEventListener("click", () => {
        activeMode = otherModeName;
        feedbackText = "";
        setBuddy(otherModeName === "words" ? "Let's grow a word!" : "Let's grow a letter!", "curious");
        renderRound("heading");
      });
      doneView.querySelector('[data-focus="finish"]')?.addEventListener("click", finishActivity);
      garden.append(heading, progress, buddy, doneView);
      parts.push(garden);
      ctx.stage.replaceChildren(el("div", { class: "typing-garden" }, parts));
      if (focusTarget) ctx.stage.querySelector(`[data-focus="${focusTarget}"]`)?.focus();
      return;
    }

    const targetLabel = isWordMode ? `Type the word ${prompt.value}` : `Type the letter ${prompt.value}`;
    const targetCardParts = [];
    if (isWordMode && prompt.visual) {
      targetCardParts.push(
        el("div", {
          class: "typing-word-picture",
          role: "img",
          "aria-label": prompt.visualLabel,
        }, renderVisual(prompt.visual, 112))
      );
    }
    targetCardParts.push(el("p", {
      class: "typing-target-text",
      "aria-label": targetLabel,
      text: prompt.value,
    }));

    const listen = createListenButton(
      prompt.value,
      isWordMode ? "Hear this word" : "Hear this letter",
      { ariaLabel: isWordMode ? `Hear the word ${prompt.value}` : `Hear the letter ${prompt.value}` }
    );
    const promptControls = el("div", { class: "typing-prompt-controls" }, [
      listen || el("p", {
        class: "typing-audio-note",
        text: "The prompt is shown above. You can practise with sound off.",
      }),
      el("button", {
        class: "btn secondary",
        type: "button",
        "data-focus": "hint",
        text: "Show me a hint",
      }),
    ]);
    promptControls.querySelector('[data-focus="hint"]').addEventListener("click", () => {
      feedbackText = isWordMode
        ? `The word starts with ${prompt.value[0]}. Look for that letter on the keyboard.`
        : `Look for ${prompt.value} on the keyboard.`;
      mode.hintLetter = isWordMode ? prompt.value[0] : prompt.value;
      feedbackKind = "info";
      setBuddy("Would you like to hear it again?", "encouraging");
      renderRound("hint");
    });

    const feedback = el("p", {
      class: "feedback",
      role: "status",
      "aria-live": "polite",
      "data-kind": feedbackKind,
      text: feedbackText,
    });
    const targetCard = el("div", { class: "typing-target-card" }, targetCardParts);
    const instruction = el("p", {
      class: "typing-instruction",
      text: isWordMode ? "Look at the picture and word. Type the whole word." : "Look at the letter. Type it below.",
    });

    const answerId = `typing-answer-${activeMode}`;
    const input = el("input", {
      id: answerId,
      class: "typing-answer",
      type: "text",
      name: "typing-answer",
      value: mode.inputValue,
      maxlength: prompt.value.length,
      autocomplete: "off",
      autocapitalize: "characters",
      spellcheck: "false",
      inputmode: keyboardVisible ? "none" : "text",
      "aria-describedby": `${answerId}-help`,
      "aria-label": targetLabel,
      disabled: mode.solved,
    });
    const answerForm = el("form", { class: "typing-entry-form" }, [
      el("label", { for: answerId, text: targetLabel }),
      input,
      el("p", { class: "typing-input-help", id: `${answerId}-help`, text: "You can use the keyboard or tap the letters below." }),
      el("div", { class: "typing-actions" }, [
        el("button", {
          class: "btn",
          type: "submit",
          "data-focus": "check",
          text: "Check my answer",
          disabled: mode.solved || !mode.inputValue.trim(),
        }),
        el("button", {
          class: "btn secondary typing-keyboard-toggle",
          type: "button",
          "data-focus": "keyboard-toggle",
          "aria-expanded": keyboardVisible ? "true" : "false",
          "aria-controls": "typing-onscreen-keyboard",
          text: keyboardVisible ? "Hide on-screen keyboard" : "Show on-screen keyboard",
        }),
      ]),
    ]);

    input.addEventListener("input", () => {
      mode.inputValue = input.value;
      answerForm.querySelector('[type="submit"]').disabled = !input.value.trim();
    });
    answerForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (mode.solved || !mode.inputValue.trim()) return;

      sessionStats.totalAttempts += 1;
      mode.attemptsThisPrompt += 1;
      if (normalizeTypingAnswer(mode.inputValue) === prompt.value) {
        mode.solved = true;
        sessionStats.correctAttempts += 1;
        if (mode.attemptsThisPrompt === 1) mode.firstTryCorrect += 1;
        mode.responses.push({
          target: prompt.value,
          typed: normalizeTypingAnswer(mode.inputValue),
          firstTry: mode.attemptsThisPrompt === 1,
        });
        if (isWordMode) sessionStats.wordsPractised += 1;
        else sessionStats.lettersPractised += 1;
        feedbackText = "Beautiful work!";
        feedbackKind = "good";
        playAnswerFeedback(feedbackKind);
        setBuddy("That's right!", "cheering");
        renderRound("next");
        const solvedCard = ctx.stage.querySelector(".typing-bloom-flower") || ctx.stage.querySelector(".feedback");
        if (solvedCard) triggerRightAnswerCelebration(solvedCard);
      } else {
        feedbackText = "Almost there. Try again!";
        feedbackKind = "gentle";
        playAnswerFeedback(feedbackKind);
        setBuddy(
          mode.attemptsThisPrompt > 1 ? "Would you like to hear it again?" : "Take your time!",
          "encouraging"
        );
        renderRound("answer");
        const answer = ctx.stage.querySelector(`#${answerId}`);
        answer?.focus();
        answer?.select();
      }
    });

    const keyboardToggle = answerForm.querySelector('[data-focus="keyboard-toggle"]');
    keyboardToggle.addEventListener("click", () => {
      keyboardVisible = !keyboardVisible;
      renderRound("keyboard-toggle");
    });

    const promptArea = el("div", { class: "typing-prompt-area" }, [
      instruction,
      targetCard,
      promptControls,
    ]);

    const answerArea = el("div", { class: "typing-answer-area" }, [answerForm]);
    const keyboard = el("div", {
      class: "typing-keyboard",
      id: "typing-onscreen-keyboard",
      role: "group",
      "aria-label": "On-screen keyboard",
      hidden: !keyboardVisible,
    });
    const keyGrid = el("div", { class: "typing-keyboard-grid" });
    for (const letter of KEYBOARD_LETTERS) {
      const key = el("button", {
        class: `btn secondary typing-key${letter === mode.hintLetter ? " is-hint" : ""}`,
        type: "button",
        "aria-label": `Type ${letter}`,
        text: letter,
      });
      key.addEventListener("click", () => {
        if (mode.solved || input.value.length >= prompt.value.length) return;
        input.value += letter;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      keyGrid.append(key);
    }
    const erase = el("button", {
      class: "btn secondary typing-key typing-key-action",
      type: "button",
      "aria-label": "Delete the last letter",
      text: "⌫",
    });
    erase.addEventListener("click", () => {
      input.value = input.value.slice(0, -1);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const clear = el("button", {
      class: "btn secondary typing-key typing-key-action",
      type: "button",
      text: "Clear",
    });
    clear.addEventListener("click", () => {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    keyboard.append(keyGrid, el("div", { class: "typing-keyboard-tools" }, [erase, clear]));
    answerArea.append(keyboard);

    const successActions = el("div", { class: "typing-actions typing-success-actions" });
    if (mode.solved) {
      successActions.append(
        el("span", { class: "typing-bloom-flower", "aria-hidden": "true", text: "🌼" }),
        el("button", {
          class: "btn",
          type: "button",
          "data-focus": "next",
          text: mode.index === mode.items.length - 1
            ? `Finish ${isWordMode ? "Word" : "Letter"} Garden`
            : `Next ${isWordMode ? "word" : "letter"}`,
        })
      );
      successActions.querySelector('[data-focus="next"]').addEventListener("click", () => {
        if (mode.index === mode.items.length - 1) {
          mode.complete = true;
          mode.inputValue = "";
          feedbackText = "";
          setBuddy("Your garden is blooming!", "cheering");
        } else {
          mode.index += 1;
          mode.inputValue = "";
          mode.attemptsThisPrompt = 0;
          mode.hintLetter = "";
          mode.solved = false;
          feedbackText = "";
          setBuddy("Take your time!", "curious");
        }
        feedbackKind = "info";
        renderRound("heading");
      });
    }

    garden.append(
      heading,
      progress,
      buddy,
      promptArea,
      answerArea,
      feedback,
      successActions
    );
    parts.push(garden);
    ctx.stage.replaceChildren(el("div", { class: "typing-garden" }, parts));

    if (focusTarget) {
      const focusable = focusTarget === "mode"
        ? ctx.stage.querySelector(`[data-mode="${activeMode}"]`)
        : ctx.stage.querySelector(`[data-focus="${focusTarget}"]`);
      focusable?.focus();
    }
  }

  renderRound();
}
