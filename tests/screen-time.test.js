import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatElapsedTime,
  getLocalLearningTime,
  startPageSession,
} from "../js/screen-time.js";

describe("activity time tracking", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z"));
    localStorage.clear();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    delete document.visibilityState;
  });

  it("counts visible time, pauses and resumes, and persists each local segment once", async () => {
    const timer = startPageSession(null, "find-the-letter");
    vi.advanceTimersByTime(2_500);
    expect(timer.getElapsedSeconds()).toBe(2);

    await timer.pause();
    vi.advanceTimersByTime(10_000);
    expect(timer.getElapsedSeconds()).toBe(2);

    timer.resume();
    vi.advanceTimersByTime(1_500);
    await timer.stop();
    await timer.stop();

    expect(timer.getElapsedSeconds()).toBe(4);
    const saved = getLocalLearningTime("guest");
    expect(saved).toEqual({
      totalSeconds: 4,
      activities: [{ activityId: "find-the-letter", durationSeconds: 4 }],
    });
    expect(JSON.parse(localStorage.getItem("bloompath.learningTime"))).toHaveLength(2);
  });

  it("pauses and resumes automatically when the tab becomes hidden", async () => {
    const timer = startPageSession(null, "matching-pairs");
    vi.advanceTimersByTime(2_000);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    vi.advanceTimersByTime(5_000);
    expect(timer.getElapsedSeconds()).toBe(2);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(2_000);
    await timer.stop();
    expect(timer.getElapsedSeconds()).toBe(4);
  });

  it("records page exits once and resumes only after a persisted page restore", async () => {
    const timer = startPageSession(null, "what-comes-next");
    vi.advanceTimersByTime(1_500);

    window.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(5_000);
    expect(timer.getElapsedSeconds()).toBe(1);

    const pageShow = new Event("pageshow");
    Object.defineProperty(pageShow, "persisted", { value: true });
    window.dispatchEvent(pageShow);
    vi.advanceTimersByTime(1_500);
    await timer.stop();

    expect(timer.getElapsedSeconds()).toBe(3);
    expect(JSON.parse(localStorage.getItem("bloompath.learningTime"))).toHaveLength(2);
  });

  it("formats elapsed time without losing hours", () => {
    expect(formatElapsedTime(65)).toBe("1:05");
    expect(formatElapsedTime(3_665)).toBe("1:01:05");
  });

  it("stops a visible activity session when its server-provided remaining time runs out", async () => {
    const onLimitReached = vi.fn();
    const timer = startPageSession(null, "find-the-letter", {
      maxElapsedSeconds: 2,
      onLimitReached,
    });

    vi.advanceTimersByTime(2_000);
    expect(timer.getElapsedSeconds()).toBe(2);
    expect(onLimitReached).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(3_000);
    expect(timer.getElapsedSeconds()).toBe(2);
    expect(onLimitReached).toHaveBeenCalledTimes(1);
    await timer.stop();
  });
});
