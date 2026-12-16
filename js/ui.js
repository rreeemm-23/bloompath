// Shared helpers. No text from users or data files is ever put into the page
// as HTML: everything is added with textContent, which keeps pages safe.

const SVG_NS = "http://www.w3.org/2000/svg";

// ---------- Building elements ----------

// el("p", { class: "note", text: "Hello" }, [child1, child2])
export function el(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "text") node.textContent = value;
    else if (name === "class") node.className = value;
    else if (typeof value === "boolean") {
      if (value) node.setAttribute(name, "");
    } else if (value !== null && value !== undefined) {
      node.setAttribute(name, value);
    }
  }
  for (const child of [].concat(children)) {
    if (child) node.append(child); // skips null, so missing pictures are fine
  }
  return node;
}

// Displays the active learner and requires logout before another profile is chosen.
export function showWho(target, profile, loginHref = "login.html") {
  if (!target || !profile) return;
  const studentSelectionPath = loginHref.split("?")[0];
  target.replaceChildren(
    `Playing as ${profile.name}. `,
    el("a", { href: `${studentSelectionPath}?role=student&logout=1`, text: "Log out" })
  );
}

// Returns a shuffled copy of a list.
export function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// Celebrates a right answer with a gentle pop animation and floating stars.
export function triggerRightAnswerCelebration(targetElement) {
  if (!(targetElement instanceof Element)) return;
  targetElement.classList.remove("is-right-celebrating");
  void targetElement.offsetWidth;
  targetElement.classList.add("is-right-celebrating");

  const burst = el("span", { class: "right-answer-burst", "aria-hidden": "true" }, [
    el("span", { class: "burst-star burst-1", text: "★" }),
    el("span", { class: "burst-star burst-2", text: "✨" }),
    el("span", { class: "burst-star burst-3", text: "★" }),
  ]);
  targetElement.append(burst);
  window.setTimeout?.(() => {
    burst.remove();
  }, 1100);
}

// A calm message box. kind: "good" | "gentle" | "info"
export function createFeedback() {
  const element = el("p", { class: "feedback", role: "status", "aria-live": "polite" });
  return {
    element,
    show(text, kind = "info") {
      element.textContent = text;
      element.dataset.kind = kind;
    },
  };
}

// Stepping-stone progress path for multi-step activities
export function renderProgressPath(total, currentIndex) {
  const list = el("ol", { class: "progress-path", "aria-hidden": "true" });
  for (let i = 0; i < total; i++) {
    let state = "upcoming";
    if (i < currentIndex) state = "done";
    else if (i === currentIndex) state = "current";
    list.append(el("li", { class: `path-dot ${state}`, text: i < currentIndex ? "★" : String(i + 1) }));
  }
  return list;
}

// ---------- Drawing pictures (inline SVG, no image files) ----------

function svgEl(tag, attributes = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function svgRoot(viewBox, size) {
  return svgEl("svg", { viewBox, width: size, height: size, "aria-hidden": "true", focusable: "false" });
}

const COLORS = {
  red: "#e25555",
  blue: "#3482e3",
  green: "#32a86b",
  yellow: "#ffd23f",
  orange: "#f79334",
  purple: "#8f63d6",
};

const SHAPES = {
  circle:    () => svgEl("circle", { cx: 50, cy: 50, r: 38 }),
  square:    () => svgEl("rect", { x: 14, y: 14, width: 72, height: 72, rx: 10 }),
  rectangle: () => svgEl("rect", { x: 8, y: 28, width: 84, height: 44, rx: 10 }),
  triangle:  () => svgEl("polygon", { points: "50,10 92,86 8,86" }),
  diamond:   () => svgEl("polygon", { points: "50,8 90,50 50,92 10,50" }),
  star:      () => svgEl("polygon", { points: "50,8 61,38 93,38 67,57 77,89 50,70 23,89 33,57 7,38 39,38" }),
  heart:     () => svgEl("path", { d: "M50 88C20 65 8 48 8 32 8 18 19 10 30 10 40 10 47 16 50 24 53 16 60 10 70 10 81 10 92 18 92 32 92 48 80 65 50 88Z" }),
};

function drawShape(shape, color, size) {
  const svg = svgRoot("0 0 100 100", size);
  const node = (SHAPES[shape] || SHAPES.circle)();
  node.setAttribute("fill", COLORS[color] || COLORS.blue);
  node.setAttribute("stroke", "currentColor"); // follows the text colour, so it works in high contrast
  node.setAttribute("stroke-width", "4");
  node.setAttribute("stroke-linejoin", "round");
  svg.append(node);
  return svg;
}

function drawFace(mood, size) {
  const svg = svgRoot("0 0 100 100", size);
  svg.append(svgEl("circle", { cx: 50, cy: 50, r: 42, class: "face-bg", stroke: "currentColor", "stroke-width": 4 }));
  const line = { fill: "none", stroke: "currentColor", "stroke-width": 4, "stroke-linecap": "round" };
  const eye = (cx) => svgEl("circle", { cx, cy: 44, r: 5, fill: "currentColor" });

  if (mood === "sad") {
    svg.append(eye(36), eye(64), svgEl("path", { ...line, d: "M32 74Q50 56 68 74" }));
  } else if (mood === "angry") {
    svg.append(
      eye(36), eye(64),
      svgEl("path", { ...line, d: "M26 28L44 36" }),
      svgEl("path", { ...line, d: "M74 28L56 36" }),
      svgEl("path", { ...line, d: "M34 72H66" })
    );
  } else if (mood === "tired") {
    svg.append(
      svgEl("path", { ...line, d: "M30 46H44" }),
      svgEl("path", { ...line, d: "M56 46H70" }),
      svgEl("ellipse", { ...line, cx: 50, cy: 70, rx: 8, ry: 6 })
    );
  } else {
    svg.append(eye(36), eye(64), svgEl("path", { ...line, d: "M30 60Q50 82 70 60" }));
  }
  return svg;
}

// Friendly cartoon animal avatars
function drawAnimal(animal, size) {
  const svg = svgRoot("0 0 100 100", size);
  const stroke = { stroke: "currentColor", "stroke-width": 3.5, "stroke-linejoin": "round", "stroke-linecap": "round" };
  const eye = (cx, cy = 48) => svgEl("circle", { cx, cy, r: 4.5, fill: "currentColor" });

  if (animal === "bunny") {
    svg.append(
      svgEl("ellipse", { cx: 36, cy: 26, rx: 9, ry: 20, fill: "#ffd6e0", ...stroke }),
      svgEl("ellipse", { cx: 64, cy: 26, rx: 9, ry: 20, fill: "#ffd6e0", ...stroke }),
      svgEl("circle", { cx: 50, cy: 58, r: 30, fill: "#fff0f3", ...stroke }),
      eye(39, 54), eye(61, 54),
      svgEl("polygon", { points: "46,61 54,61 50,66", fill: "#ff7b9c" }),
      svgEl("path", { d: "M42 70Q50 76 58 70", fill: "none", ...stroke })
    );
  } else if (animal === "bear") {
    svg.append(
      svgEl("circle", { cx: 26, cy: 30, r: 12, fill: "#f4b87a", ...stroke }),
      svgEl("circle", { cx: 74, cy: 30, r: 12, fill: "#f4b87a", ...stroke }),
      svgEl("circle", { cx: 50, cy: 56, r: 31, fill: "#f4b87a", ...stroke }),
      svgEl("ellipse", { cx: 50, cy: 64, rx: 14, ry: 11, fill: "#ffe4c4" }),
      eye(38, 49), eye(62, 49),
      svgEl("ellipse", { cx: 50, cy: 60, rx: 5, ry: 3.5, fill: "currentColor" }),
      svgEl("path", { d: "M44 68Q50 73 56 68", fill: "none", ...stroke })
    );
  } else if (animal === "fox") {
    svg.append(
      svgEl("polygon", { points: "18,46 28,16 46,34", fill: "#ff8c42", ...stroke }),
      svgEl("polygon", { points: "82,46 72,16 54,34", fill: "#ff8c42", ...stroke }),
      svgEl("circle", { cx: 50, cy: 58, r: 30, fill: "#ff8c42", ...stroke }),
      svgEl("path", { d: "M24 62Q50 48 76 62Q66 86 50 86Q34 86 24 62Z", fill: "#fff8ee" }),
      eye(38, 52), eye(62, 52),
      svgEl("circle", { cx: 50, cy: 66, r: 4.5, fill: "currentColor" }),
      svgEl("path", { d: "M43 74Q50 79 57 74", fill: "none", ...stroke })
    );
  } else if (animal === "cat") {
    svg.append(
      svgEl("polygon", { points: "22,46 26,18 46,34", fill: "#9be7d8", ...stroke }),
      svgEl("polygon", { points: "78,46 74,18 54,34", fill: "#9be7d8", ...stroke }),
      svgEl("circle", { cx: 50, cy: 57, r: 29, fill: "#ccf5ec", ...stroke }),
      eye(38, 53), eye(62, 53),
      svgEl("polygon", { points: "46,60 54,60 50,65", fill: "#ff7b9c" }),
      svgEl("path", { d: "M16 58H30 M16 65H30 M70 58H84 M70 65H84", fill: "none", ...stroke }),
      svgEl("path", { d: "M43 70Q50 75 57 70", fill: "none", ...stroke })
    );
  } else if (animal === "frog") {
    svg.append(
      svgEl("circle", { cx: 34, cy: 33, r: 12, fill: "#8de08d", ...stroke }),
      svgEl("circle", { cx: 66, cy: 33, r: 12, fill: "#8de08d", ...stroke }),
      svgEl("ellipse", { cx: 50, cy: 60, rx: 34, ry: 26, fill: "#8de08d", ...stroke }),
      svgEl("circle", { cx: 34, cy: 33, r: 6, fill: "#ffffff" }),
      svgEl("circle", { cx: 66, cy: 33, r: 6, fill: "#ffffff" }),
      eye(34, 33), eye(66, 33),
      svgEl("circle", { cx: 28, cy: 62, r: 5, fill: "#ffb3b3" }),
      svgEl("circle", { cx: 72, cy: 62, r: 5, fill: "#ffb3b3" }),
      svgEl("path", { d: "M36 64Q50 76 64 64", fill: "none", ...stroke })
    );
  } else {
    // Sunny owl (default)
    svg.append(
      svgEl("polygon", { points: "22,38 24,18 42,30", fill: "#c5a3ff", ...stroke }),
      svgEl("polygon", { points: "78,38 76,18 58,30", fill: "#c5a3ff", ...stroke }),
      svgEl("circle", { cx: 50, cy: 56, r: 30, fill: "#d9c2ff", ...stroke }),
      svgEl("circle", { cx: 38, cy: 50, r: 11, fill: "#ffffff", ...stroke }),
      svgEl("circle", { cx: 62, cy: 50, r: 11, fill: "#ffffff", ...stroke }),
      eye(38, 50), eye(62, 50),
      svgEl("polygon", { points: "45,58 55,58 50,67", fill: "#ffd23f", ...stroke })
    );
  }

  return svg;
}

// Playful multi-colour cartoon category illustrations
export function drawCategoryScene(categoryId, size = 64) {
  const svg = svgRoot("0 0 100 100", size);
  const stroke = { stroke: "currentColor", "stroke-width": 3.2, "stroke-linejoin": "round", "stroke-linecap": "round" };

  if (categoryId === "academics") {
    svg.append(
      svgEl("rect", { x: 14, y: 26, width: 36, height: 52, rx: 6, fill: "#7cc8ff", ...stroke }),
      svgEl("rect", { x: 50, y: 26, width: 36, height: 52, rx: 6, fill: "#ffffff", ...stroke }),
      svgEl("path", { d: "M58 40H78 M58 52H78 M58 64H72", fill: "none", ...stroke }),
      svgEl("polygon", { points: "32,10 36,20 46,20 38,26 41,36 32,30 23,36 26,26 18,20 28,20", fill: "#ffd23f", ...stroke })
    );
  } else if (categoryId === "recognition") {
    svg.append(
      svgEl("circle", { cx: 32, cy: 36, r: 18, fill: "#ff7b6b", ...stroke }),
      svgEl("rect", { x: 54, y: 20, width: 30, height: 30, rx: 6, fill: "#ffd23f", ...stroke }),
      svgEl("polygon", { points: "50,50 74,88 26,88", fill: "#4db5ff", ...stroke })
    );
  } else if (categoryId === "memory") {
    svg.append(
      svgEl("rect", { x: 14, y: 24, width: 36, height: 46, rx: 8, fill: "#ffd23f", ...stroke }),
      svgEl("rect", { x: 48, y: 32, width: 38, height: 48, rx: 8, fill: "#ffffff", ...stroke }),
      svgEl("polygon", { points: "67,44 71,52 80,53 73,59 75,68 67,63 59,68 61,59 54,53 63,52", fill: "#8f63d6", ...stroke })
    );
  } else if (categoryId === "communication") {
    svg.append(
      svgEl("path", { d: "M16 46A28 24 0 1 1 68 58L74 74L54 68A28 24 0 0 1 16 46Z", fill: "#d9c2ff", ...stroke }),
      svgEl("path", { d: "M44 58C35 51 31 46 31 41C31 37 34 34 38 34C41 34 43 36 44 38C45 36 47 34 50 34C54 34 57 37 57 41C57 46 53 51 44 58Z", fill: "#ff7b6b", ...stroke })
    );
  } else {
    // Daily life cozy cottage + sun
    svg.append(
      svgEl("circle", { cx: 78, cy: 22, r: 12, fill: "#ffd23f", ...stroke }),
      svgEl("polygon", { points: "16,48 50,20 84,48", fill: "#ff8c7a", ...stroke }),
      svgEl("rect", { x: 24, y: 48, width: 52, height: 36, rx: 4, fill: "#fff7e6", ...stroke }),
      svgEl("rect", { x: 43, y: 60, width: 14, height: 24, rx: 2, fill: "#7cc8ff", ...stroke })
    );
  }
  return svg;
}

// Simple line icons. Each one is drawn on a 24 x 24 grid.
const ICONS = {
  book:     "M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2z M4 20a2 2 0 0 0 2 2h13v-4",
  ball:     "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M7 5l5 7 5-7 M12 12l-3 8 M12 12l8 3",
  fish:     "M3 12c3-4 7-6 12-6 3 0 5 2 7 6-2 4-4 6-7 6-5 0-9-2-12-6z M3 12 1 8v8z M15 10h.01 M13 13q1 1 2 0",
  shapes:   "M3.5 7a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0z M14.5 3.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z M12 20.5l4.5-7.5 4.5 7.5z",
  grid:     "M5 3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M15 3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M5 13h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z M15 13h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z",
  chat:     "M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z",
  house:    "M3 11.5 12 4l9 7.5 M5.5 10v10h13V10 M10 20v-5h4v5",
  leaf:     "M12 21v-9 M12 12c0-4 3-6.5 7-6.5 0 4-3 6.5-7 6.5z M12 15c0-3-2.2-5-5.5-5 0 3 2.2 5 5.5 5z",
  cup:      "M5 8h11v6a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5z M16 10h1.5a2.5 2.5 0 0 1 0 5H16 M4 21h13",
  apple:    "M12 8c-2-1.5-7-1-7 4.5 0 4 3 8 5 8 .8 0 1.2-.5 2-.5s1.2.5 2 .5c2 0 5-4 5-8 0-5.5-5-6-7-4.5z M12 8c0-2 1-3.5 3-4.5",
  bed:      "M3 19V6 M3 15h18 M21 19v-6a3 3 0 0 0-3-3h-8v5",
  hand:     "M8 13V6.5a1.5 1.5 0 0 1 3 0V11 M11 11V4.5a1.5 1.5 0 0 1 3 0V11 M14 11V6.5a1.5 1.5 0 0 1 3 0V15c0 3.5-2.5 6-6 6-3 0-4.5-1.5-6-4l-1.5-2.5a1.5 1.5 0 0 1 2.5-1.5L8 14",
  shirt:    "M8 3L3 7l3 3 2-1v12h8V9l2 1 3-3-5-4a4 4 0 0 1-8 0z",
  sun:      "M12 3v2 M12 19v2 M3 12h2 M19 12h2 M5.64 5.64l1.42 1.42 M16.94 16.94l1.42 1.42 M18.36 5.64l-1.42 1.42 M7.06 16.94l-1.42 1.42 M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z",
  coat:     "M8 3L2 8l3 3 3-2v12h8V9l3 2 3-3-6-5a4 4 0 0 1-8 0z M12 7v14",
  umbrella: "M3 12a9 9 0 0 1 18 0z M12 12v6a2 2 0 0 1-4 0",
};

function drawIcon(name, size) {
  const svg = svgRoot("0 0 24 24", size);
  svg.append(svgEl("path", {
    d: ICONS[name] || "",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.8,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }));
  return svg;
}

function drawCoin(denomination, size) {
  const value = Number(denomination);
  const svg = svgRoot("0 0 100 100", size);
  const outerFill =
    value === 10 ? "#f5c542" : value === 5 ? "#f6c954" : value === 2 ? "#e8edf3" : "#dce5ee";
  const innerFill =
    value === 10 ? "#eef3f8" : outerFill;

  svg.append(
    svgEl("circle", {
      cx: 50,
      cy: 50,
      r: 44,
      fill: outerFill,
      stroke: "currentColor",
      "stroke-width": 4,
    })
  );
  svg.append(
    svgEl("circle", {
      cx: 50,
      cy: 50,
      r: 33,
      fill: innerFill,
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-dasharray": value === 10 ? "none" : "4 3",
    })
  );
  const label = svgEl("text", {
    x: 50,
    y: 59,
    "text-anchor": "middle",
    fill: "#1d2d35",
    "font-size": value >= 10 ? "26" : "30",
    "font-weight": "900",
    "font-family": "inherit",
  });
  label.textContent = `₹${value}`;
  svg.append(label);
  return svg;
}

// Turns a "visual" spec into an element we can put on the page.
// Returns null if there is no picture, so callers can simply skip it.
export function renderVisual(spec, size = 64) {
  if (!spec) return null;

  switch (spec.type) {
    case "shape":
      return drawShape(spec.shape, spec.color, size);
    case "face":
      return drawFace(spec.mood, size);
    case "animal":
      return drawAnimal(spec.animal, size);
    case "scene":
      return drawCategoryScene(spec.category, size);
    case "icon":
      return drawIcon(spec.name, size);
    case "coins": {
      const row = el("span", { class: "visual-row coin-row", "aria-hidden": "true" });
      for (const coin of spec.coins || []) {
        row.append(drawCoin(coin, Math.round(size * 0.78)));
      }
      return row;
    }
    case "text":
      return el("span", { class: "visual-text", "aria-hidden": "true", text: spec.text });
    case "count": {
      const row = el("span", { class: "visual-row", "aria-hidden": "true" });
      for (let i = 0; i < spec.count; i++) row.append(drawShape(spec.shape, spec.color, Math.round(size * 0.6)));
      return row;
    }
    case "row": {
      const row = el("span", { class: "visual-row", "aria-hidden": "true" });
      for (const item of spec.items) {
        const child = renderVisual(item, Math.round(size * 0.7));
        if (child) row.append(child);
      }
      return row;
    }
    default:
      return null;
  }
}
