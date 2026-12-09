import { describe, expect, it } from "vitest";
import data from "../data/activities.json";

describe("activity data", () => {
  it("defines the required 13 activities in sequence and assigns the right categories", () => {
    expect(data.categories).toHaveLength(5);
    expect(data.activities).toHaveLength(13);
    expect(new Set(data.categories.map((category) => category.id)).size).toBe(data.categories.length);
    expect(new Set(data.activities.map((activity) => activity.id)).size).toBe(data.activities.length);

    const expected = [
      ["find-the-letter", "academics"],
      ["count-the-objects", "academics"],
      ["counting-coins", "academics"],
      ["typing-garden", "academics"],
      ["match-the-shape", "recognition"],
      ["match-the-colour", "recognition"],
      ["matching-pairs", "memory"],
      ["what-comes-next", "memory"],
      ["remember-the-sequence", "memory"],
      ["how-do-i-feel", "communication"],
      ["what-do-i-need", "communication"],
      ["morning-routine", "living"],
      ["what-should-i-wear", "living"],
    ];
    const activities = data.activities.slice().sort((a, b) => a.sequenceOrder - b.sequenceOrder);
    const categoryIds = new Set(data.categories.map((category) => category.id));
    activities.forEach((activity, index) => {
      expect(activity.sequenceOrder).toBe(index + 1);
      expect([activity.id, activity.category]).toEqual(expected[index]);
      expect(categoryIds.has(activity.category), `${activity.id} references an unknown category`).toBe(true);
      expect(activity.title).toEqual(expect.any(String));
      expect(activity.instruction).toEqual(expect.any(String));
      expect(["choice", "order", "pairs", "typing", "sequence"]).toContain(activity.type);
      expect(activity).toHaveProperty("demo.text");
      expect(activity).toHaveProperty("demo.speak");
      expect(activity).toHaveProperty("demo.visual");
      expect(activity).not.toHaveProperty("questions");
      expect(activity).not.toHaveProperty("answer");
    });
  });
});
