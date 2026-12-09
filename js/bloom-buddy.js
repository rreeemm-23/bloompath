import { renderBloom } from "./mascot.js";
import {
  isSoundOn,
  isSpeechAvailable,
  setSpeechEnabled,
  speak,
  stopSpeaking,
} from "./speech.js";
import { loadSettings, saveSettings } from "./settings.js";

const RESPONSES = [
  { label: "I did it!", message: "Yay! You did it!", mood: "cheering" },
  { label: "Let's try again", message: "Let's try again!", mood: "encouraging" },
  { label: "Cheer me on", message: "You're doing great!", mood: "happy" },
];

const WELCOME = "Hi, little learner! I'm Bloom Buddy. Let's learn together!";

function makeButton(label, className = "btn secondary") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  return button;
}

export function mountBloomBuddy() {
  if (document.getElementById("bloom-buddy-widget")) return null;

  let latestMessage = WELCOME;
  const showWelcome = !document.querySelector(".role-selection");
  const root = document.createElement("div");
  root.id = "bloom-buddy-widget";
  root.className = "bloom-buddy-widget";

  const greeting = document.createElement("aside");
  greeting.className = "bloom-buddy-greeting";
  greeting.hidden = !showWelcome;
  greeting.setAttribute("aria-label", "A welcome from Bloom Buddy");
  const greetingAvatar = document.createElement("span");
  greetingAvatar.className = "bloom-buddy-greeting-avatar";
  greetingAvatar.setAttribute("aria-hidden", "true");
  greetingAvatar.append(renderBloom("happy", 56));
  const greetingText = document.createElement("p");
  greetingText.textContent = WELCOME;
  const dismissGreeting = makeButton("Got it", "bloom-buddy-dismiss");
  dismissGreeting.setAttribute("aria-label", "Hide Bloom Buddy's welcome");
  greeting.append(greetingAvatar, greetingText, dismissGreeting);

  const panel = document.createElement("section");
  panel.id = "bloom-buddy-panel";
  panel.className = "bloom-buddy-panel";
  panel.setAttribute("aria-labelledby", "bloom-buddy-title");
  panel.hidden = true;

  const panelHeader = document.createElement("div");
  panelHeader.className = "bloom-buddy-header";
  const avatar = document.createElement("span");
  avatar.className = "bloom-buddy-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.append(renderBloom("happy", 48));
  const titleGroup = document.createElement("div");
  const title = document.createElement("h2");
  title.id = "bloom-buddy-title";
  title.textContent = "Bloom Buddy";
  const subtitle = document.createElement("p");
  subtitle.textContent = "Pick a kind message.";
  titleGroup.append(title, subtitle);
  const closeButton = makeButton("Close", "bloom-buddy-close");
  closeButton.setAttribute("aria-label", "Close Bloom Buddy chat");
  panelHeader.append(avatar, titleGroup, closeButton);

  const message = document.createElement("p");
  message.className = "bloom-buddy-message";
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  message.setAttribute("aria-atomic", "true");
  message.textContent = latestMessage;

  function setBuddyMessage(text, mood = "happy", speakNow = false) {
    latestMessage = String(text || WELCOME);
    message.textContent = latestMessage;
    avatar.replaceChildren(renderBloom(mood, 48));
    if (speakNow && isSpeechAvailable() && isSoundOn()) speak(latestMessage);
    updateSoundControls();
  }

  const taskActions = document.createElement("div");
  taskActions.className = "bloom-buddy-task-actions";
  const listenInstructions = makeButton("Listen to instructions");
  listenInstructions.classList.add("bloom-buddy-listen-instructions");
  listenInstructions.addEventListener("click", () => {
    const instructions = document.getElementById("activity-instruction")?.textContent?.trim();
    if (!instructions) {
      setBuddyMessage("Pick an activity and I'll help you get started.", "curious");
      return;
    }
    setBuddyMessage(instructions, "curious", true);
  });
  const askForHint = makeButton("Show me a hint");
  askForHint.classList.add("bloom-buddy-show-hint");
  askForHint.addEventListener("click", () => {
    const hintButton = [...document.querySelectorAll("#stage button")].find((button) => {
      const label = button.textContent.trim();
      return !button.disabled && !button.hidden && /hint|peek/i.test(label);
    });
    if (hintButton) {
      hintButton.click();
      return;
    }
    const hint = document.querySelector("#stage .hint-text")?.textContent?.trim();
    setBuddyMessage(hint || "Take another look at the picture, then try one step at a time.", "encouraging");
  });
  taskActions.append(listenInstructions, askForHint);

  const choices = document.createElement("div");
  choices.className = "bloom-buddy-choices";
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "Choose an encouraging message");
  const responseButtons = RESPONSES.map((response) => {
    const button = makeButton(response.label);
    button.classList.add("bloom-buddy-choice");
    button.addEventListener("click", () => {
      latestMessage = response.message;
      message.textContent = latestMessage;
      avatar.replaceChildren(renderBloom(response.mood, 48));
      if (isSpeechAvailable() && isSoundOn()) speak(latestMessage);
    });
    choices.append(button);
    return button;
  });

  const controls = document.createElement("div");
  controls.className = "bloom-buddy-controls";
  const repeatButton = makeButton("Repeat message");
  repeatButton.disabled = true;
  repeatButton.addEventListener("click", () => {
    if (isSpeechAvailable() && isSoundOn() && latestMessage) speak(latestMessage);
  });

  const muteButton = makeButton("");
  muteButton.setAttribute("aria-pressed", "false");
  const voiceStatus = document.createElement("p");
  voiceStatus.className = "bloom-buddy-voice-status";
  voiceStatus.setAttribute("aria-live", "polite");
  muteButton.addEventListener("click", () => {
    if (!isSpeechAvailable()) return;
    const enabled = !isSoundOn();
    const settings = loadSettings();
    settings.sound = enabled ? "on" : "off";
    saveSettings(settings);
    setSpeechEnabled(enabled);
    updateSoundControls();
  });
  controls.append(repeatButton, muteButton);

  const toggleButton = makeButton("", "bloom-buddy-toggle btn");
  toggleButton.setAttribute("aria-controls", panel.id);
  toggleButton.setAttribute("aria-expanded", "false");
  const toggleAvatar = document.createElement("span");
  toggleAvatar.setAttribute("aria-hidden", "true");
  toggleAvatar.append(renderBloom("happy", 44));
  const toggleLabel = document.createElement("span");
  toggleLabel.textContent = "Bloom Buddy";
  toggleButton.append(toggleAvatar, toggleLabel);
  const notificationButton = makeButton("Open latest update", "btn secondary bloom-buddy-notification");
  notificationButton.hidden = true;
  notificationButton.addEventListener("click", () => {
    window.dispatchEvent(new CustomEvent("bloompath:open-notification"));
  });

  function updateSoundControls() {
    const speechAvailable = isSpeechAvailable();
    const soundOn = speechAvailable && isSoundOn();
    repeatButton.disabled = !soundOn || !latestMessage;
    muteButton.disabled = !speechAvailable;
    muteButton.textContent = soundOn ? "Mute voice" : "Turn voice on";
    muteButton.setAttribute("aria-pressed", String(!soundOn));
    if (!isSpeechAvailable()) {
      voiceStatus.textContent = "Voice is not available in this browser.";
    } else {
      voiceStatus.textContent = soundOn ? "Voice is on." : "Voice is muted.";
    }
  }

  function setOpen(open, restoreFocus = false) {
    panel.hidden = !open;
    greeting.hidden = open || !showWelcome;
    toggleButton.setAttribute("aria-expanded", String(open));
    toggleButton.setAttribute(
      "aria-label",
      `${open ? "Close" : "Open"} Bloom Buddy chat`
    );
    if (!open) {
      stopSpeaking();
      if (restoreFocus) toggleButton.focus();
    } else {
      responseButtons[0].focus();
    }
  }

  toggleButton.setAttribute("aria-label", "Open Bloom Buddy chat");
  toggleButton.addEventListener("click", () => setOpen(panel.hidden));
  closeButton.addEventListener("click", () => setOpen(false, true));
  dismissGreeting.addEventListener("click", () => {
    greeting.hidden = true;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) setOpen(false, true);
  });

  panel.append(panelHeader, message, taskActions, choices, controls, voiceStatus);
  root.append(greeting, panel, notificationButton, toggleButton);
  document.body.append(root);
  updateSoundControls();

  const onNotificationUpdate = (event) => {
    const unread = Number(event?.detail?.unreadCount || 0);
    const customSummary = typeof event?.detail?.summary === "string" ? event.detail.summary : "";
    if (unread > 0) {
      toggleLabel.textContent = `Bloom Buddy (${unread})`;
      avatar.replaceChildren(renderBloom("cheering", 48));
      notificationButton.hidden = false;
      if (customSummary) {
        setBuddyMessage(customSummary, "cheering");
      }
    } else {
      toggleLabel.textContent = "Bloom Buddy";
      notificationButton.hidden = true;
    }
  };
  window.addEventListener("bloompath:notifications", onNotificationUpdate);
  window.addEventListener("bloompath:buddysay", (event) => {
    const detail = event.detail || {};
    if (typeof detail.message !== "string" || !detail.message.trim()) return;
    setBuddyMessage(detail.message, detail.mood || "happy", Boolean(detail.speak));
  });

  return root;
}

export function publishBuddyNotifications(unreadCount, summary = "") {
  window.dispatchEvent(
    new CustomEvent("bloompath:notifications", {
      detail: { unreadCount, summary },
    })
  );
}

export function publishBuddyMessage(message, mood = "happy", speak = false) {
  window.dispatchEvent(
    new CustomEvent("bloompath:buddysay", {
      detail: { message, mood, speak },
    })
  );
}
