import { loadSettings } from "./settings.js";
import { speak } from "./speech.js";

const PRAISE = [
  "Yay! Awesome job!",
  "Woohoo! You did it!",
  "Hooray! Way to go!",
  "Amazing! You got it!",
];
const ENCOURAGEMENT = [
  "Oops! Try again!",
  "Nice try! Pick another.",
  "You can do it!",
  "Take your time!",
];

let lastPhraseIndex = { good: -1, gentle: -1 };
let lastFeedbackAt = Number.NEGATIVE_INFINITY;
let audioContext;
let activeOscillators = [];

function choosePhrase(kind) {
  const phrases = kind === "good" ? PRAISE : ENCOURAGEMENT;
  let index = Math.floor(Math.random() * phrases.length);
  if (index === lastPhraseIndex[kind]) index = (index + 1) % phrases.length;
  lastPhraseIndex[kind] = index;
  return phrases[index];
}

function playCue(kind) {
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) return;

  try {
    audioContext ??= new AudioContextConstructor();
  } catch (error) {
    console.warn("The activity sound cue could not start.", error);
    return;
  }

  for (const oscillator of activeOscillators) oscillator.stop();
  activeOscillators = [];

  if (audioContext.state === "suspended") {
    audioContext.resume().catch((error) => console.warn("The activity sound cue could not resume.", error));
  }

  const notes = kind === "good"
    ? [
        { frequency: 523.25, offset: 0 },
        { frequency: 659.25, offset: 0.1 },
        { frequency: 783.99, offset: 0.2 },
        { frequency: 1046.5, offset: 0.3 },
      ]
    : [{ frequency: 392, offset: 0 }, { frequency: 349.23, offset: 0.13 }];
  const now = audioContext.currentTime;

  for (const note of notes) {
    const oscillator = audioContext.createOscillator();
    const volume = audioContext.createGain();
    const startsAt = now + note.offset;
    const endsAt = startsAt + 0.11;
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(note.frequency, startsAt);
    volume.gain.setValueAtTime(0.0001, startsAt);
    volume.gain.exponentialRampToValueAtTime(0.035, startsAt + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, endsAt);
    oscillator.connect(volume);
    volume.connect(audioContext.destination);
    oscillator.start(startsAt);
    oscillator.stop(endsAt);
    oscillator.addEventListener("ended", () => {
      activeOscillators = activeOscillators.filter((active) => active !== oscillator);
    }, { once: true });
    activeOscillators.push(oscillator);
  }
}

export function playAnswerFeedback(kind) {
  if (kind !== "good" && kind !== "gentle") return false;
  if (loadSettings().sound !== "on") return false;

  const now = performance.now();
  if (now - lastFeedbackAt < 350) return false;
  lastFeedbackAt = now;

  playCue(kind);
  speak(choosePhrase(kind), { pitch: kind === "good" ? 1.18 : 1.08 });
  return true;
}

function stopCue() {
  for (const oscillator of activeOscillators) oscillator.stop();
  activeOscillators = [];
  if (audioContext && audioContext.state !== "closed") {
    audioContext.close().catch((error) => console.warn("The activity sound cue could not close.", error));
    audioContext = undefined;
  }
}

export function stopAnswerFeedback() {
  stopCue();
}

window.addEventListener("pagehide", stopCue);
