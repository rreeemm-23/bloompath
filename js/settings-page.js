import { initSettingsForm, loadSettings } from "./settings.js";
import {
  isSpeechAvailable,
  getEnglishVoices,
  onVoicesLoaded,
  pickPreferredVoice,
  speak,
} from "./speech.js";
import { el } from "./ui.js";
import { renderBloom } from "./mascot.js";

const settingsMascot = document.getElementById("settings-mascot");
if (settingsMascot) settingsMascot.append(renderBloom("happy", 104));

const voicePanel = document.getElementById("voice-settings-panel");
const voiceUnavailable = document.getElementById("voice-unavailable");
const voiceSelect = document.getElementById("voice-select");
const testButton = document.getElementById("test-voice");
const voiceStatus = document.getElementById("voice-status");

function populateVoices() {
  if (!voiceSelect) return;
  const savedVoice = loadSettings().voice;
  const voices = getEnglishVoices();

  const options = [
    el("option", { value: "auto", text: "Auto (warmest English voice on this device)" }),
  ];

  for (const voice of voices) {
    const label = `${voice.name} (${voice.lang})`;
    options.push(el("option", { value: voice.voiceURI, text: label }));
  }

  voiceSelect.replaceChildren(...options);

  const hasSaved = options.some((opt) => opt.value === savedVoice);
  voiceSelect.value = hasSaved ? savedVoice : "auto";
}

function updateVoiceStatus(settings = loadSettings()) {
  if (!voiceStatus) return;

  if (!isSpeechAvailable()) {
    voiceStatus.textContent = "";
    return;
  }

  if (settings.sound !== "on") {
    voiceStatus.textContent = "Sound is currently off. Turn Sound on to hear voice reading.";
    if (testButton) testButton.disabled = true;
    return;
  }

  if (testButton) testButton.disabled = false;
  const chosen = pickPreferredVoice(settings.voice);
  if (chosen) {
    voiceStatus.textContent = `Current voice: ${chosen.name} (${chosen.lang}).`;
  } else {
    voiceStatus.textContent = "No English device voices were detected yet. Written instructions always stay visible.";
  }
}

const formHandle = initSettingsForm((updated) => {
  updateVoiceStatus(updated);
});

if (!isSpeechAvailable()) {
  if (voicePanel) voicePanel.hidden = true;
  if (voiceUnavailable) voiceUnavailable.hidden = false;
} else {
  if (voicePanel) voicePanel.hidden = false;
  if (voiceUnavailable) voiceUnavailable.hidden = true;

  onVoicesLoaded(() => {
    populateVoices();
    if (formHandle) formHandle.resync();
    updateVoiceStatus();
  });

  if (testButton) {
    testButton.addEventListener("click", () => {
      const current = loadSettings();
      if (current.sound !== "on") {
        updateVoiceStatus(current);
        return;
      }
      speak("Hello, little learner! Let's try together! You're doing a great job!", {
        clipKey: "greeting.test",
      });
    });
  }

  updateVoiceStatus();
}
