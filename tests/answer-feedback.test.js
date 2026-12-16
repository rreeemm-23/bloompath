import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSettings, saveSettings } from "../js/settings.js";

vi.mock("../js/speech.js", () => ({ speak: vi.fn() }));

let playAnswerFeedback;
let speak;

function mockAudioContext() {
  const oscillator = {
    frequency: { setValueAtTime: vi.fn() },
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    addEventListener: vi.fn(),
  };
  const gain = {
    gain: {
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn(),
  };
  const context = {
    state: "running",
    currentTime: 0,
    destination: {},
    createOscillator: vi.fn(() => oscillator),
    createGain: vi.fn(() => gain),
    close: vi.fn(() => Promise.resolve()),
  };
  vi.stubGlobal("AudioContext", vi.fn(function AudioContext() {
    return context;
  }));
  return context;
}

describe("automatic answer feedback", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ playAnswerFeedback } = await import("../js/answer-feedback.js"));
    ({ speak } = await import("../js/speech.js"));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z"));
    localStorage.clear();
    saveSettings({ ...loadSettings(), sound: "on" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("plays a gentle cue and varied praise after correct answers", () => {
    const context = mockAudioContext();
    expect(playAnswerFeedback("good")).toBe(true);
    expect(context.createOscillator).toHaveBeenCalledTimes(4);
    expect(speak).toHaveBeenCalledWith(expect.any(String), { pitch: 1.18 });

    vi.advanceTimersByTime(400);
    expect(playAnswerFeedback("good")).toBe(true);
    expect(speak.mock.calls[0][0]).not.toBe(speak.mock.calls[1][0]);
  });

  it("gives supportive spoken feedback for incorrect answers", () => {
    mockAudioContext();
    expect(playAnswerFeedback("gentle")).toBe(true);
    expect(speak).toHaveBeenCalledWith(expect.stringMatching(/oops|nice try|you can do it|take your time/i), {
      pitch: 1.08,
    });
  });

  it("does not play effects or speech when sound is off or feedback is informational", () => {
    const context = mockAudioContext();
    saveSettings({ ...loadSettings(), sound: "off" });

    expect(playAnswerFeedback("good")).toBe(false);
    expect(playAnswerFeedback("info")).toBe(false);
    expect(context.createOscillator).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();
  });

  it("throttles repeated feedback events", () => {
    mockAudioContext();
    expect(playAnswerFeedback("good")).toBe(true);
    expect(playAnswerFeedback("gentle")).toBe(false);
    expect(speak).toHaveBeenCalledTimes(1);
  });
});
