import { el, renderVisual, showWho } from "./ui.js";
import { createMascotBanner } from "./mascot.js";
import { getActiveProgressStats } from "./progress.js";
import {
  clearActiveStudent,
  getActiveStudentId,
  getActiveStudentPracticeProfile,
  onStudentLogout,
} from "./students.js";
import { mountBloomBuddy } from "./bloom-buddy.js";

const DATA_URL = new URL("../data/activities.json", import.meta.url);

const TYPE_LABELS = {
  choice: "Pick the answer",
  pairs: "Memory game",
  order: "Put in order",
  typing: "Typing practice",
  sequence: "Picture memory",
};

const DIFFICULTY_LABELS = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
};

const content = document.getElementById("content");
const pageTitle = document.getElementById("page-title");
const pageIntro = document.getElementById("page-intro");
const backLink = document.getElementById("back-link");
const mascotSlot = document.getElementById("mascot-slot");

mountBloomBuddy();
onStudentLogout(() => {
  clearActiveStudent({ announce: false });
  window.location.replace("login.html?role=student");
});

async function loadData() {
  const response = await fetch(DATA_URL);
  if (!response.ok) throw new Error(`Could not load activities (status ${response.status})`);
  const data = await response.json();
  if (!data || !Array.isArray(data.categories) || !Array.isArray(data.activities)) {
    throw new Error("Activities data is missing required lists");
  }
  return {
    ...data,
    activities: [...data.activities].sort((a, b) => (a.sequenceOrder || 0) - (b.sequenceOrder || 0)),
  };
}

function showLoadError(
  message = "Could not load games. Please reload."
) {
  content.replaceChildren(el("p", { class: "notice", text: message }));
}

function renderStarMeter(earned, total, label, difficulty) {
  const stars = [];
  for (let i = 0; i < total; i++) {
    stars.push(
      el("span", {
        class: i < earned ? "meter-star earned" : "meter-star",
        "aria-hidden": "true",
        text: "★",
      })
    );
  }
  const meterParts = [
    el("div", { class: "meter-stars" }, stars),
    el("p", { class: "meter-text", text: label }),
  ];
  if (difficulty) {
    meterParts.push(
      el("p", {
        class: "difficulty-pill",
        text: `Level: ${DIFFICULTY_LABELS[difficulty] || "Medium"}`,
      })
    );
  }
  return el("div", { class: "star-meter" }, meterParts);
}

function showCategories(data, stats, student, notFound) {
  if (mascotSlot) {
    mascotSlot.replaceChildren(
      createMascotBanner({
        mood: "happy",
        message: `Hi, ${student.name}! Pick a game!`,
        speakText: `Hi ${student.name}! Pick a game!`,
        clipKey: "greeting.categories",
      })
    );
  }

  const parts = [];
  if (notFound) {
    parts.push(el("p", { class: "notice", text: "Pick a game below!" }));
  }

  parts.push(
    renderStarMeter(
      stats.stars,
      data.activities.length,
      `${stats.stars} of ${data.activities.length} big stars`,
      student.difficulty
    )
  );

  const list = el("ul", { class: "tile-grid" });
  for (const category of data.categories) {
    if (!category || !category.id) continue;
    const catItems = data.activities.filter((a) => a && a.category === category.id);
    const catDone = catItems.filter((a) => stats.completedIds.has(a.id)).length;

    const tile = el(
      "a",
      { class: `tile ${category.id}`, href: `activities.html?category=${encodeURIComponent(category.id)}` },
      [
        el("span", { class: "icon", "aria-hidden": "true" }, renderVisual({ type: "scene", category: category.id }, 64)),
        el("span", { class: "label", text: category.title }),
        el("span", { class: "hint", text: category.description }),
        el("span", { class: "tile-stars", text: `★ ${catDone} / ${catItems.length} stars` }),
      ]
    );
    list.append(el("li", {}, tile));
  }
  parts.push(list);
  content.replaceChildren(...parts);
}

function showActivities(data, category, stats, student) {
  document.title = `${category.title} | BloomPath`;
  pageTitle.textContent = category.title;
  pageIntro.textContent = "Tap any game to play!";
  backLink.textContent = "← Back to games";
  backLink.href = "activities.html";

  if (mascotSlot) {
    mascotSlot.replaceChildren(
      createMascotBanner({
        mood: "curious",
        message: `Let's play, ${student.name}! Tap any game.`,
        speakText: `Let's play! Tap any game.`,
        clipKey: `greeting.${category.id}`,
      })
    );
  }

  const items = data.activities.filter((activity) => activity && activity.category === category.id);
  if (items.length === 0) {
    content.replaceChildren(el("p", { class: "notice", text: "No games here yet." }));
    return;
  }

  const earnedInCat = items.filter((a) => stats.completedIds.has(a.id)).length;
  const parts = [
    renderStarMeter(
      earnedInCat,
      items.length,
      `${earnedInCat} of ${items.length} stars`,
      student.difficulty
    ),
  ];

  const list = el("ul", { class: "activity-list" });
  for (const activity of items) {
    const typeLabel = TYPE_LABELS[activity.type] || "Game";
    const completed = stats.completedIds.has(activity.id);

    const cardParts = [
      el(
        "span",
        { class: "activity-illustration", "aria-hidden": "true" },
        renderVisual(activity.visual || { type: "shape", shape: "star", color: "yellow" }, 76)
      ),
      el("span", { class: "activity-type-pill", text: typeLabel }),
      el("span", { class: "activity-title", text: activity.title }),
      el("span", { class: "activity-summary", text: activity.summary }),
      completed
        ? el("span", { class: "activity-status earned", text: "★ Star earned!" })
        : el("span", { class: "activity-status", text: "Play ▶" }),
    ];

    const card = el(
      "a",
      {
        class: `activity-card ${category.id}`,
        href: `activity.html?id=${encodeURIComponent(activity.id)}`,
      },
      cardParts
    );

    list.append(el("li", {}, card));
  }
  parts.push(list);
  content.replaceChildren(...parts);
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
    showLoadError("We could not verify this learner session. Please log out and sign in again.");
    return;
  }

  showWho(document.getElementById("who"), cloudStudent);

  let data;
  try {
    data = await loadData();
  } catch (error) {
    console.error(error);
    showLoadError();
    return;
  }

  let stats;
  try {
    stats = await getActiveProgressStats(cloudStudent.id);
  } catch (error) {
    console.error("Could not load active learner progress.", error);
    showLoadError("We could not load your saved progress. Please ask your teacher to sign in again.");
    return;
  }

  const categoryId = new URLSearchParams(window.location.search).get("category");
  const category = data.categories.find((c) => c && c.id === categoryId);

  if (category) showActivities(data, category, stats, cloudStudent);
  else showCategories(data, stats, cloudStudent, Boolean(categoryId));
}

main();
