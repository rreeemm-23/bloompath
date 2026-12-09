import { el } from "./ui.js";
import { createListenButton } from "./speech.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// Renders Bloom Buddy, the friendly little goblin, with expressive moods.
export function renderBloom(mood = "happy", size = 96) {
  const root = svg("svg", {
    viewBox: "0 0 120 120",
    width: size,
    height: size,
    class: `bloom-mascot mood-${mood}`,
    "aria-hidden": "true",
    focusable: "false",
  });

  root.append(
    svg("path", { d: "M45 91Q60 84 75 91L81 106Q82 114 73 115H47Q38 114 39 106Z", class: "bloom-body" }),
    svg("ellipse", { cx: 48, cy: 112, rx: 10, ry: 4, class: "bloom-foot" }),
    svg("ellipse", { cx: 72, cy: 112, rx: 10, ry: 4, class: "bloom-foot" }),
    svg("path", { d: "M37 56Q26 43 14 40Q15 58 34 73L42 68Z", class: "bloom-ear" }),
    svg("path", { d: "M83 56Q94 43 106 40Q105 58 86 73L78 68Z", class: "bloom-ear" }),
    svg("path", { d: "M31 66Q24 53 19 47Q21 60 35 68Z", class: "bloom-ear-inner" }),
    svg("path", { d: "M89 66Q96 53 101 47Q99 60 85 68Z", class: "bloom-ear-inner" }),
    svg("path", { d: "M31 69Q30 43 60 41Q90 43 89 69Q88 96 60 101Q32 96 31 69Z", class: "bloom-face" }),
    svg("path", { d: "M43 52Q48 48 53 50", class: "bloom-brow" }),
    svg("path", { d: "M67 50Q72 48 77 52", class: "bloom-brow" }),
    svg("circle", { cx: 60, cy: 77, r: 2, class: "bloom-nose" }),
    svg("ellipse", { cx: 42, cy: 80, rx: 5.5, ry: 3.5, class: "bloom-cheek" }),
    svg("ellipse", { cx: 78, cy: 80, rx: 5.5, ry: 3.5, class: "bloom-cheek" }),
    svg("path", { d: "M37 49Q41 35 53 31Q56 24 68 26Q81 29 84 48Q61 41 37 49Z", class: "bloom-hat" }),
    svg("path", { d: "M32 48Q60 39 88 48Q84 56 60 57Q38 56 32 48Z", class: "bloom-hat-brim" }),
    svg("path", { d: "M53 31Q43 24 47 15Q59 13 61 29Z", class: "bloom-hat-leaf" }),
    svg("path", { d: "M62 29Q65 15 77 15Q82 24 69 32Z", class: "bloom-hat-leaf" }),
    svg("path", { d: "M49 19Q54 22 58 28M76 19Q71 23 67 29", class: "bloom-hat-vein" }),
    svg("circle", { cx: 82, cy: 25, r: 4, class: "bloom-flower-petal" }),
    svg("circle", { cx: 87, cy: 29, r: 4, class: "bloom-flower-petal" }),
    svg("circle", { cx: 82, cy: 33, r: 4, class: "bloom-flower-petal" }),
    svg("circle", { cx: 78, cy: 29, r: 4, class: "bloom-flower-petal" }),
    svg("circle", { cx: 82, cy: 29, r: 2, class: "bloom-flower-center" })
  );

  if (mood === "cheering") {
    root.append(
      svg("path", { d: "M44 69Q49 63 54 69", class: "bloom-line", "stroke-width": 3, "stroke-linecap": "round" }),
      svg("path", { d: "M66 69Q71 63 76 69", class: "bloom-line", "stroke-width": 3, "stroke-linecap": "round" }),
      svg("path", { d: "M50 82Q60 91 70 82Q68 91 60 91Q52 91 50 82Z", class: "bloom-smile-fill" }),
      svg("polygon", { points: "16,22 19,28 25,29 20,33 22,39 16,36 10,39 12,33 7,29 13,28", class: "bloom-sparkle" }),
      svg("polygon", { points: "103,18 106,24 112,25 107,29 109,35 103,32 97,35 99,29 94,25 100,24", class: "bloom-sparkle" })
    );
  } else if (mood === "encouraging") {
    root.append(
      svg("circle", { cx: 49, cy: 70, r: 5, class: "bloom-eye" }),
      svg("path", { d: "M66 70Q71 66 76 70", class: "bloom-line", "stroke-width": 3, "stroke-linecap": "round" }),
      svg("path", { d: "M51 83Q60 91 69 83", class: "bloom-line", "stroke-width": 3, "stroke-linecap": "round" }),
      svg("path", {
        d: "M102 34C96 29 92 24 92 20C92 16 95 14 98 14C100 14 101.5 15.5 102 17.5C102.5 15.5 104 14 106 14C109 14 112 16 112 20C112 24 108 29 102 34Z",
        class: "bloom-sparkle",
      })
    );
  } else {
    const eyeRadius = mood === "curious" ? 5.5 : 5;
    root.append(
      svg("ellipse", { cx: 49, cy: 70, rx: eyeRadius, ry: eyeRadius + 1, class: "bloom-eye" }),
      svg("ellipse", { cx: 71, cy: 70, rx: eyeRadius, ry: eyeRadius + 1, class: "bloom-eye" }),
      svg("circle", { cx: 50.5, cy: 68, r: 1.8, class: "bloom-eye-shine" }),
      svg("circle", { cx: 72.5, cy: 68, r: 1.8, class: "bloom-eye-shine" }),
      svg("path", { d: "M51 83Q60 91 69 83", class: "bloom-line", "stroke-width": 3, "stroke-linecap": "round" })
    );
    if (mood === "listening") {
      root.append(
        svg("path", { d: "M96 66A9 9 0 0 1 96 82M103 61A16 16 0 0 1 103 87", class: "bloom-line", "stroke-width": 3, "stroke-linecap": "round" })
      );
    } else if (mood === "curious") {
      root.append(svg("circle", { cx: 105, cy: 38, r: 4, class: "bloom-sparkle" }));
    }
  }

  return root;
}

// Builds a friendly Bloom speech-bubble card with an optional Listen button.
export function createMascotBanner({ mood = "happy", message, speakText, clipKey = "", size = 76 }) {
  const listen = speakText
    ? createListenButton(speakText, "Listen", { compact: true, clipKey })
    : null;

  return el("div", { class: "mascot-banner" }, [
    el("div", { class: "mascot-avatar" }, renderBloom(mood, size)),
    el("div", { class: "mascot-bubble" }, [
      el("p", { class: "mascot-message", text: message }),
      listen,
    ]),
  ]);
}
