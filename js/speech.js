import { loadSettings } from "./settings.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const SPEED_RATES = {
  slow: 0.78,
  gentle: 0.88,
  normal: 0.98,
};

// Optional registry for original recorded audio clips (e.g., greetings or praise).
// When a clip key is registered, speak() plays the recording and falls back to
// Web Speech synthesis if no recording exists or playback fails.
const AUDIO_CLIPS = new Map();

let cachedVoices = [];
let pendingSpeakTimer = null;
let activeAudio = null;
let runtimeSoundOverride = null;
const listenButtons = new Set();
const voiceListeners = new Set();

export function registerAudioClip(key, url) {
  if (typeof key === "string" && typeof url === "string" && key && url) {
    AUDIO_CLIPS.set(key, url);
  }
}

export function isSpeechAvailable() {
  return "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

export function isSoundOn() {
  return runtimeSoundOverride ?? loadSettings().sound === "on";
}

function syncListenButtons() {
  const soundOn = isSpeechAvailable() && isSoundOn();
  for (const button of listenButtons) {
    button.disabled = !soundOn;
    const label = button.dataset.listenLabel;
    if (label) {
      button.setAttribute("aria-label", soundOn ? label : `${label}. Voice is muted.`);
    }
    button.title = soundOn ? "" : "Voice is muted. Turn it on in Bloom Buddy or Settings.";
  }
}

export function setSpeechEnabled(enabled) {
  runtimeSoundOverride = Boolean(enabled);
  if (!runtimeSoundOverride) stopSpeaking();
  syncListenButtons();
}

window.addEventListener("bloompath:settingschange", () => {
  runtimeSoundOverride = null;
  syncListenButtons();
});

function refreshVoices() {
  if (!isSpeechAvailable()) return [];
  const next = window.speechSynthesis.getVoices();
  if (Array.isArray(next)) cachedVoices = next;
  return cachedVoices;
}

function notifyVoiceListeners() {
  const voices = getEnglishVoices();
  for (const listener of voiceListeners) {
    try {
      listener(voices);
    } catch {
      // ignore listener errors
    }
  }
}

if (isSpeechAvailable()) {
  refreshVoices();
  const handleVoicesChanged = () => {
    refreshVoices();
    notifyVoiceListeners();
  };
  if (typeof window.speechSynthesis.addEventListener === "function") {
    window.speechSynthesis.addEventListener("voiceschanged", handleVoicesChanged);
  } else {
    window.speechSynthesis.onvoiceschanged = handleVoicesChanged;
  }
}

export function onVoicesLoaded(callback) {
  if (typeof callback !== "function") return () => {};
  voiceListeners.add(callback);
  callback(getEnglishVoices());
  return () => voiceListeners.delete(callback);
}

// Scores an English voice for warmth, clarity, and naturalness without hard-requiring
// any single vendor voice.
function scoreVoice(voice) {
  const name = (voice.name || "").toLowerCase();
  const lang = (voice.lang || "").toLowerCase();
  if (!lang.startsWith("en")) return -1000;

  let score = 0;

  // Reject robotic novelty voices
  const robotic = ["espeak", "zarvox", "trinoids", "albert", "fred", "bad news", "bells", "boing", "whisper"];
  if (robotic.some((word) => name.includes(word))) return -500;

  // Prefer natural/neural/enhanced voices when available
  if (name.includes("natural") || name.includes("neural") || name.includes("online")) score += 45;
  if (name.includes("enhanced") || name.includes("premium") || name.includes("google")) score += 20;

  // Prefer gentle, female-sounding educational voice options when available
  const warmFemaleHints = [
    "female", "aria", "jenny", "sonia", "libby", "maisie", "neerja", "heera",
    "veena", "samantha", "karen", "moira", "tessa", "serena", "ava", "emma",
    "zira", "susan", "hazel", "kate",
  ];
  if (warmFemaleHints.some((hint) => name.includes(hint))) score += 30;

  // Test en-IN and en-US (plus en-GB/en-AU) clearly
  if (lang.startsWith("en-in")) score += 14;
  else if (lang.startsWith("en-us")) score += 12;
  else if (lang.startsWith("en-gb")) score += 10;
  else score += 6;

  if (voice.localService) score += 4;
  return score;
}

export function getEnglishVoices() {
  const voices = cachedVoices.length > 0 ? cachedVoices : refreshVoices();
  return voices
    .filter((v) => v && typeof v.lang === "string" && v.lang.toLowerCase().startsWith("en"))
    .sort((a, b) => scoreVoice(b) - scoreVoice(a));
}

export function pickPreferredVoice(requestedUri = loadSettings().voice) {
  const english = getEnglishVoices();
  if (english.length === 0) return null;

  if (requestedUri && requestedUri !== "auto") {
    const exact = english.find((v) => v.voiceURI === requestedUri || v.name === requestedUri);
    if (exact) return exact;
  }
  return english[0];
}

// Adds gentle pacing between short sentences so browsers do not rush phrases together.
function formatForGentleSpeech(text) {
  return String(text)
    .replace(/\s+/g, " ")
    .replace(/([.!?])\s+/g, "$1  ")
    .trim();
}

export function stopSpeaking() {
  if (pendingSpeakTimer) {
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeAudio = null;
  }
  if (isSpeechAvailable()) {
    window.speechSynthesis.cancel();
  }
}

function speakWithSynthesis(text, overrideSettings) {
  if (!isSpeechAvailable()) return false;

  const settings = { ...loadSettings(), ...overrideSettings };
  if (settings.sound !== "on") return false;

  const utterance = new SpeechSynthesisUtterance(formatForGentleSpeech(text));
  const voice = pickPreferredVoice(settings.voice);
  utterance.lang = voice?.lang || "en-US";
  utterance.rate = SPEED_RATES[settings.speed] ?? SPEED_RATES.gentle;
  const requestedPitch = Number(overrideSettings?.pitch);
  utterance.pitch = Number.isFinite(requestedPitch) ? requestedPitch : 1.12;  // warm, cheerful pitch
  utterance.volume = 0.94;
  if (voice) utterance.voice = voice;

  const synth = window.speechSynthesis;
  if (synth.speaking || synth.pending) {
    synth.cancel();
    // Brief delay prevents Chromium from dropping the utterance immediately after cancel().
    pendingSpeakTimer = setTimeout(() => {
      pendingSpeakTimer = null;
      synth.speak(utterance);
    }, 50);
  } else {
    synth.speak(utterance);
  }
  return true;
}

// Speaks short, warm phrases using an original audio clip if registered, or device speech.
export function speak(text, options = {}) {
  if (!text) return false;
  const settings = { ...loadSettings(), ...options.settings };
  if (settings.sound !== "on") return false;

  if (pendingSpeakTimer) {
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  if (activeAudio) {
    try {
      activeAudio.pause();
    } catch {
      // ignore
    }
    activeAudio = null;
  }

  const clipUrl = options.clipKey ? AUDIO_CLIPS.get(options.clipKey) : null;
  if (clipUrl && typeof Audio === "function") {
    try {
      if (isSpeechAvailable()) window.speechSynthesis.cancel();
      const audio = new Audio(clipUrl);
      audio.playbackRate = SPEED_RATES[settings.speed] ?? SPEED_RATES.gentle;
      activeAudio = audio;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          if (activeAudio === audio) activeAudio = null;
          speakWithSynthesis(text, settings);
        });
      }
      return true;
    } catch {
      activeAudio = null;
    }
  }

  const mergedSettings = {
    ...settings,
    ...(typeof options.pitch === "number" ? { pitch: options.pitch } : {}),
  };
  return speakWithSynthesis(text, mergedSettings);
}

// Builds a "Listen" or "Replay" button, or returns null when speech is unavailable/off.
export function createListenButton(text, label = "Listen", options = {}) {
  if (!text || !isSpeechAvailable()) return null;

  const { compact = false, ariaLabel = "", replay = false, clipKey = "" } = options;

  const icon = document.createElementNS(SVG_NS, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", compact ? "20" : "24");
  icon.setAttribute("height", compact ? "20" : "24");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    replay
      ? "M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5"
      : "M11 5 6 9H3v6h3l5 4z M15.5 8.5a5 5 0 0 1 0 7 M18.5 5.5a9 9 0 0 1 0 13"
  );
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.9");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  icon.append(path);

  const button = document.createElement("button");
  button.type = "button";
  button.className = compact ? "btn secondary listen-btn compact" : "btn secondary listen-btn";
  button.append(icon);
  if (label) button.append(document.createTextNode(label));
  button.dataset.listenLabel = ariaLabel || label || "Listen";
  listenButtons.add(button);
  syncListenButtons();

  button.addEventListener("click", () => {
    const resolved = typeof text === "function" ? text() : text;
    speak(resolved, { clipKey });
  });
  return button;
}

// Stop talking when the person navigates away or hides the page.
window.addEventListener("pagehide", stopSpeaking);
window.addEventListener("pagehide", () => listenButtons.clear());
window.addEventListener("beforeunload", stopSpeaking);
