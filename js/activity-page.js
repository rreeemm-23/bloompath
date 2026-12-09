import { createListenButton, stopSpeaking } from "./speech.js";
import {
  checkQuestionAnswer,
  getActivityQuestions,
  getActiveProgressStats,
  submitActivityAttempt,
} from "./progress.js";
import { el, renderVisual, showWho } from "./ui.js";
import { renderBloom } from "./mascot.js";
import {
  clearActiveStudent,
  getStudentDailyTimeBudget,
  getActiveStudentId,
  getActiveStudentPracticeProfile,
  onStudentLogout,
} from "./students.js";
import {
  formatElapsedTime,
  isDailyTimeLimitError,
  startPageSession,
} from "./screen-time.js";
import { loadSettings, saveSettings } from "./settings.js";
import { stopAnswerFeedback } from "./answer-feedback.js";
import { mountBloomBuddy, publishBuddyMessage } from "./bloom-buddy.js";

const DATA_URL = new URL("../data/activities.json", import.meta.url);

mountBloomBuddy();
onStudentLogout(() => {
  clearActiveStudent({ announce: false });
  window.location.replace("login.html?role=student");
});

const TEMPLATES = {
  choice: () => import("./activities/choice.js"),
  pairs: () => import("./activities/pairs.js"),
  order: () => import("./activities/order.js"),
  typing: () => import("./activities/typing-garden.js"),
  sequence: () => import("./activities/sequence.js"),
};

const WORD_VISUALS = {
  CAT: { visualLabel: "A friendly cat", visual: { type: "animal", animal: "cat" } },
  SUN: { visualLabel: "A bright sun", visual: { type: "icon", name: "sun" } },
  BALL: { visualLabel: "A round ball", visual: { type: "icon", name: "ball" } },
  FISH: { visualLabel: "A little fish", visual: { type: "icon", name: "fish" } },
  APPLE: { visualLabel: "A crisp apple", visual: { type: "icon", name: "apple" } },
  BOOK: { visualLabel: "An open book", visual: { type: "icon", name: "book" } },
  HOUSE: { visualLabel: "A cozy house", visual: { type: "icon", name: "house" } },
  FLOWER: { visualLabel: "A garden flower", visual: { type: "icon", name: "leaf" } },
  SCHOOL: { visualLabel: "School time", visual: { type: "icon", name: "book" } },
  GARDEN: { visualLabel: "Green garden leaves", visual: { type: "icon", name: "leaf" } },
  FRIEND: { visualLabel: "A smiling friend", visual: { type: "face", mood: "happy" } },
  HAPPY: { visualLabel: "A happy face", visual: { type: "face", mood: "happy" } },
};

function buildRuntimeActivity(catalogActivity, serverPayload) {
  const activity = {
    ...catalogActivity,
    difficulty: serverPayload?.difficulty || "medium",
  };
  const serverQuestions = Array.isArray(serverPayload?.questions) ? serverPayload.questions : [];
  const first = serverQuestions[0] || {};
  const meta = first.metadata || {};

  if (activity.type === "choice") {
    activity.questions = serverQuestions.map((q) => ({
      questionIndex: q.question_index,
      prompt: q.prompt,
      options: q.options || [],
      speak: q.metadata?.speak || q.prompt,
      visual: q.metadata?.visual || null,
      visualLabel: q.metadata?.visualLabel || "",
      hint: q.metadata?.hint || "",
      largeLabels: Boolean(q.metadata?.largeLabels ?? catalogActivity.largeLabels),
    }));
  } else if (activity.type === "order") {
    activity.steps = Array.isArray(first.options) ? first.options : [];
  } else if (activity.type === "pairs") {
    activity.pairs = Array.isArray(meta.pairs) ? meta.pairs : [];
  } else if (activity.type === "sequence") {
    activity.sequencePreview = Array.isArray(meta.sequencePreview) ? meta.sequencePreview : [];
    activity.choices = Array.isArray(meta.choices) ? meta.choices : activity.sequencePreview;
  } else if (activity.type === "typing") {
    activity.letters = Array.isArray(meta.letters) ? meta.letters : ["A", "B", "C", "D"];
    const words = Array.isArray(meta.words) ? meta.words : ["CAT", "SUN"];
    activity.words = words.map((word) => {
      const upper = String(word).toUpperCase();
      const art = WORD_VISUALS[upper] || {
        visualLabel: `The word ${upper}`,
        visual: { type: "text", text: upper[0] || "A" },
      };
      return { word: upper, ...art };
    });
  }

  return activity;
}

const titleEl = document.getElementById("activity-title");
const instructionEl = document.getElementById("activity-instruction");
const listenSlot = document.getElementById("listen-slot");
const mascotSlot = document.getElementById("activity-mascot");
const errorEl = document.getElementById("load-error");
const demoPanel = document.getElementById("activity-demo");
const demoTitle = document.getElementById("demo-title");
const demoVisual = document.getElementById("demo-visual");
const demoText = document.getElementById("demo-text");
const demoListenSlot = document.getElementById("demo-listen-slot");
const demoStartBtn = document.getElementById("demo-start-btn");
const stage = document.getElementById("stage");
const summary = document.getElementById("summary");
const summaryMascot = document.getElementById("summary-mascot");
const summaryTitle = document.getElementById("summary-title");
const summaryText = document.getElementById("summary-text");
const summaryNote = document.getElementById("summary-note");
const summaryListenSlot = document.getElementById("summary-listen-slot");
const summaryNext = document.getElementById("summary-next");
const againButton = document.getElementById("again");
const summaryBack = document.getElementById("summary-back");
const backLink = document.getElementById("back-link");
const activityControls = document.getElementById("activity-controls");
const activityTime = document.getElementById("activity-time");
const pauseActivityButton = document.getElementById("activity-pause");
const soundToggleButton = document.getElementById("activity-sound-toggle");
const pausedPanel = document.getElementById("activity-paused");
const resumeActivityButton = document.getElementById("activity-resume");
let activityTimer;
let startingGame = false;

function updateSoundToggle() {
  if (!soundToggleButton) return;
  const enabled = loadSettings().sound === "on";
  soundToggleButton.textContent = `Sound & voice: ${enabled ? "On" : "Off"}`;
  soundToggleButton.setAttribute("aria-pressed", String(enabled));
  soundToggleButton.setAttribute(
    "aria-label",
    enabled ? "Turn sound and spoken feedback off" : "Turn sound and spoken feedback on"
  );
}

if (soundToggleButton) {
  soundToggleButton.addEventListener("click", () => {
    const settings = loadSettings();
    settings.sound = settings.sound === "on" ? "off" : "on";
    saveSettings(settings);
    if (settings.sound === "off") {
      stopSpeaking();
      stopAnswerFeedback();
    }
    updateSoundToggle();
  });
  window.addEventListener("bloompath:settingschange", updateSoundToggle);
  updateSoundToggle();
}

if (pauseActivityButton) {
  pauseActivityButton.addEventListener("click", () => {
    if (!activityTimer) return;
    activityTimer.pause().catch((error) => console.error("Could not pause the activity timer.", error));
    stage.hidden = true;
    pausedPanel.hidden = false;
    pauseActivityButton.hidden = true;
    resumeActivityButton.focus();
  });
}

if (resumeActivityButton) {
  resumeActivityButton.addEventListener("click", () => {
    if (!activityTimer) return;
    activityTimer.resume();
    pausedPanel.hidden = true;
    stage.hidden = false;
    pauseActivityButton.hidden = false;
    stage.querySelector("input:not(:disabled), button:not(:disabled)")?.focus();
  });
}

function setMascotMood(mood = "happy") {
  if (!mascotSlot) return;
  mascotSlot.replaceChildren(renderBloom(mood, 72));
  if (mood === "cheering") {
    publishBuddyMessage("Great choice! Keep going!", "cheering");
  } else if (mood === "encouraging") {
    publishBuddyMessage("That's okay. Take your time and try again.", "encouraging");
  }
}

function showProblem(message, backHref = "activities.html") {
  titleEl.textContent = "Oops, let's go back";
  instructionEl.textContent = "";
  errorEl.replaceChildren(
    document.createTextNode(`${message} `),
    el("a", { href: backHref, text: "Go back to adventures" })
  );
  errorEl.hidden = false;
  if (demoPanel) demoPanel.hidden = true;
  stage.hidden = true;
  setMascotMood("encouraging");
}

async function main() {
  if (!getActiveStudentId()) {
    window.location.replace("login.html?role=student");
    return;
  }

  let cloudStudent = null;
  try {
    cloudStudent = await getActiveStudentPracticeProfile();
    if (!cloudStudent) {
      clearActiveStudent();
      window.location.replace("login.html?role=student");
      return;
    }
  } catch (error) {
    console.error("Could not verify the active student session.", error);
    showProblem("We could not verify this learner session. Please log out and sign in again.", "login.html?role=student&logout=1");
    return;
  }

  showWho(document.getElementById("who"), cloudStudent);

  const id = new URLSearchParams(window.location.search).get("id");
  if (!id) {
    showProblem("No game was chosen yet. Please go back and pick one!");
    return;
  }

  let data;
  try {
    const response = await fetch(DATA_URL);
    if (!response.ok) throw new Error(`Status ${response.status}`);
    data = await response.json();
  } catch (error) {
    console.error(error);
    showProblem("We could not load this game catalog. Please reload and try again.");
    return;
  }

  const allActivities = (Array.isArray(data?.activities) ? data.activities : [])
    .slice()
    .sort((a, b) => (a.sequenceOrder || 0) - (b.sequenceOrder || 0));
  const catalogActivity = allActivities.find((a) => a && a.id === id);
  if (!catalogActivity) {
    showProblem("We could not find that game. Please go back and pick another one.");
    return;
  }

  // Enforce sequential progression lock before opening any later activity
  try {
    const stats = await getActiveProgressStats(cloudStudent.id);
    const blocker = allActivities.find(
      (other) =>
        (other.sequenceOrder || 0) < (catalogActivity.sequenceOrder || 0) &&
        !stats.completedIds.has(other.id)
    );
    if (blocker) {
      showProblem(
        `Step ${catalogActivity.sequenceOrder} (${catalogActivity.title}) is locked right now. Finish Step ${blocker.sequenceOrder} (${blocker.title}) first!`,
        `activities.html?category=${encodeURIComponent(blocker.category)}`
      );
      return;
    }
  } catch (error) {
    console.error("Could not verify progression status.", error);
    showProblem("We could not check your unlocked activities yet. Please reload.");
    return;
  }

  let serverPayload;
  try {
    serverPayload = await getActivityQuestions(catalogActivity.id);
  } catch (error) {
    console.error("Could not load difficulty-scaled activity questions.", error);
    showProblem(error.message || "We could not load this game's questions. Please try again.");
    return;
  }

  const activity = buildRuntimeActivity(catalogActivity, serverPayload);

  const loadTemplate = TEMPLATES[activity.type];
  if (!loadTemplate) {
    showProblem("This game uses a type we do not know yet.");
    return;
  }

  let template;
  try {
    template = await loadTemplate();
  } catch (error) {
    console.error(error);
    showProblem("We could not load this game's code. Please try again.");
    return;
  }

  const groupLink = `activities.html?category=${encodeURIComponent(activity.category)}`;
  document.title = `${activity.title} | BloomPath`;
  titleEl.textContent = `${activity.title} (${activity.difficulty[0].toUpperCase()}${activity.difficulty.slice(1)})`;
  instructionEl.textContent = activity.instruction;
  backLink.href = groupLink;
  summaryBack.href = groupLink;

  const listen = createListenButton(activity.instruction, "Listen to instructions", {
    clipKey: `instruction.${activity.id}`,
  });
  const replay = createListenButton(activity.instruction, "Replay", {
    compact: true,
    replay: true,
    ariaLabel: "Replay instructions",
    clipKey: `instruction.${activity.id}`,
  });
  const demoButton = activity.demo
    ? el("button", { class: "btn secondary", type: "button", text: "See picture example" })
    : null;
  if (demoButton) {
    demoButton.addEventListener("click", () => showDemo(false));
  }

  listenSlot.replaceChildren(
    el("div", { class: "listen-row" }, [listen, replay, demoButton].filter(Boolean))
  );

  function showDemo(isInitial) {
    if (!demoPanel || !activity.demo) {
      beginGame(false);
      return;
    }
    if (activityTimer) {
      activityTimer.pause().catch(() => {});
    }
    stage.hidden = true;
    activityControls.hidden = true;
    summary.hidden = true;
    demoTitle.textContent = activity.demo.title || "Watch how it works!";
    demoText.textContent = activity.demo.text || "";
    const vis = renderVisual(activity.demo.visual, 96);
    demoVisual.replaceChildren(vis || "");
    demoVisual.setAttribute("aria-label", activity.demo.visualLabel || "Demonstration picture");
    demoVisual.hidden = !vis;
    const listenDemo = createListenButton(activity.demo.speak || activity.demo.text, "Listen to example");
    demoListenSlot.replaceChildren(listenDemo || "");
    if (demoStartBtn) {
      demoStartBtn.textContent = isInitial ? "Got it! Start activity" : "Back to activity";
    }
    demoPanel.hidden = false;
    setMascotMood("happy");
  }

  async function finish(result) {
    if (activityTimer) {
      const completedTimer = activityTimer;
      activityTimer = undefined;
      await completedTimer.stop();
    }
    activityControls.hidden = true;
    pausedPanel.hidden = true;

    let savedProgress = null;
    let dailyTimeLimitReached = false;
    try {
      savedProgress = await submitActivityAttempt({
        activityId: activity.id,
        responses: Array.isArray(result.responses) ? result.responses : [],
        turns: result.turns ?? null,
      });
    } catch (error) {
      console.error("Could not submit verified activity attempt.", error);
      dailyTimeLimitReached = isDailyTimeLimitError(error);
    }

    setMascotMood(dailyTimeLimitReached ? "encouraging" : "cheering");
    if (summaryMascot) {
      summaryMascot.replaceChildren(renderBloom(dailyTimeLimitReached ? "encouraging" : "cheering", 104));
    }

    summaryText.textContent = dailyTimeLimitReached
      ? "Your learning time is up for today. Your effort still matters!"
      : result.message;
    if (savedProgress) {
      summaryNote.textContent = savedProgress.is_first_completion
        ? "★ You earned a permanent star! You're doing a great job!"
        : "★ Great replay! You already earned your permanent star for this activity.";
      const nextActivity = allActivities.find(
        (candidate) => candidate.sequenceOrder > activity.sequenceOrder
      );
      if (summaryNext) {
        summaryNext.href = nextActivity
          ? `activity.html?id=${encodeURIComponent(nextActivity.id)}`
          : "activities.html";
        summaryNext.textContent = nextActivity ? "Next Activity" : "All activities";
        summaryNext.hidden = false;
      }
      publishBuddyMessage(
        savedProgress.is_first_completion
          ? `Great job, ${cloudStudent.name}! You finished ${activity.title} and earned a star.`
          : `Great replay, ${cloudStudent.name}! Your star is safe.`,
        "cheering"
      );
    } else {
      summaryNote.textContent = dailyTimeLimitReached
        ? "Your Teacher's daily learning-time limit has been reached. No activity star was added."
        : "You finished! Your attempt could not be saved right now. Please ask your Teacher or check the connection.";
      if (summaryNext) summaryNext.hidden = true;
      publishBuddyMessage(
        dailyTimeLimitReached
          ? "Your learning time is up for today. Come back tomorrow!"
          : "You finished! Your progress could not be saved yet. Please try again later.",
        "encouraging"
      );
    }

    if (summaryListenSlot) {
      const cheerText = `Wonderful! You did it! ${result.message} ${summaryNote.textContent}`;
      const replayCheer = createListenButton(cheerText, "Replay celebration", {
        replay: true,
        clipKey: "praise.finish",
      });
      if (replayCheer) summaryListenSlot.replaceChildren(replayCheer);
      else summaryListenSlot.replaceChildren();
    }

    summary.hidden = false;
    summaryTitle.focus();
  }

  let startedOnce = false;

  async function beginGame(moveFocus) {
    if (demoPanel) demoPanel.hidden = true;
    summary.hidden = true;
    stage.hidden = false;
    pauseActivityButton.hidden = false;
    pausedPanel.hidden = true;

    if (!startedOnce) {
      if (startingGame) return;
      startingGame = true;
      let dailyBudget;
      try {
        dailyBudget = await getStudentDailyTimeBudget(cloudStudent.id);
      } catch (error) {
        startingGame = false;
        console.error("Could not check the daily learning-time budget.", error);
        showProblem("We could not check today's learning time. Please reload or ask your Teacher.");
        return;
      }
      if (dailyBudget.remainingSeconds === 0) {
        startingGame = false;
        showProblem("Your Teacher's daily learning-time limit has been reached. You can try again tomorrow.");
        return;
      }

      startedOnce = true;
      startingGame = false;
      activityTime.textContent = "0:00";
      stage.replaceChildren();
      setMascotMood("curious");
      publishBuddyMessage(`Let's play ${activity.title}! Take your time.`, "curious");
      template.start(activity, {
        stage,
        finish,
        setMascotMood,
        onHint: (hint) => publishBuddyMessage(hint, "curious"),
        checkAnswer: (questionIndex, answerPayload) =>
          checkQuestionAnswer(activity.id, questionIndex, answerPayload),
      });
      activityControls.hidden = false;
      activityTimer = startPageSession(cloudStudent.id, activity.id, {
        maxElapsedSeconds: dailyBudget.remainingSeconds,
        onElapsed: (seconds) => {
          activityTime.textContent = formatElapsedTime(seconds);
        },
        onLimitReached: () => {
          activityTimer = undefined;
          activityControls.hidden = true;
          pausedPanel.hidden = true;
          showProblem("Your Teacher's daily learning-time limit has been reached. You can try again tomorrow.");
        },
      });
    } else {
      activityControls.hidden = false;
      activityTimer?.resume();
    }
    if (moveFocus) titleEl.focus();
  }

  async function resetAndStart(moveFocus) {
    startedOnce = false;
    await beginGame(moveFocus);
  }

  if (demoStartBtn) {
    demoStartBtn.addEventListener("click", () => {
      void beginGame(true);
    });
  }
  againButton.addEventListener("click", () => {
    void resetAndStart(true);
  });

  if (activity.demo) {
    showDemo(true);
  } else {
    void beginGame(false);
  }
}

main();
