// Twiggy's behaviour: which pose, how it moves, and the short moments that follow a real event.
import { food, genie, genieHead } from "./art.js";
import { alive, isStill, move, pixels } from "./stage.js";
import { h } from "./ui.js";

/** @typedef {import("./art.js").Mood} Mood */

/** Moods in which something happens. The others move slowly. @type {Mood[]} */
const BUSY = ["search", "cook", "celebrate", "greet", "happy", "success", "talk", "listen"];
/** @param {Mood} mood @param {number} f */
export const pose = (mood, f) => ({
  frame: BUSY.includes(mood) ? f >> 1 : f >> 2,
  blink: f > 0 && f % 19 === 0,
});

let pointerX = -1;
if (matchMedia("(pointer: fine)").matches)
  window.addEventListener("pointermove", (e) => (pointerX = e.clientX), { passive: true });

/**
 * A living Twiggy. With `friendly` it waves first, follows the pointer with its eyes and laughs when it is tapped.
 * @param {Mood} mood @param {number} [scale] @param {{ cls?: string, friendly?: boolean, dish?: string }} [o]
 */
export function mascot(mood, scale = 2, { cls = "", friendly = false, dish } = {}) {
  let since = 0;
  let laughs = 0;
  /** @type {HTMLCanvasElement | null} */
  let el = null;
  el = alive(
    (f) => {
      since++;
      if (!friendly) return genie(mood, { ...pose(mood, f), ...(dish && { dish }) });
      const now = laughs-- > 0 ? "happy" : since < 16 ? "greet" : mood;
      let look = 0;
      if (el && pointerX >= 0) {
        const box = el.getBoundingClientRect();
        const off = pointerX - (box.left + box.width / 2);
        look = Math.abs(off) < box.width / 2 ? 0 : Math.sign(off);
      }
      return genie(now, { ...pose(now, f), look });
    },
    scale,
    `mascot ${cls}`,
  );
  if (friendly)
    el.addEventListener("pointerdown", () => {
      laughs = 9;
      hop(el);
    });
  return el;
}
/** A small jump. @param {Element | null | undefined} el */
export const hop = (el) =>
  el &&
  move(
    el,
    { transform: ["translateY(0) scaleY(1)", "translateY(-9px) scaleY(1.04)", "translateY(0) scaleY(1)"] },
    { duration: 0.34 },
  );
export const headShot = () => pixels(genieHead("idle"), 1);

/** Shown while something loads, if it takes long enough to be noticed. @param {Mood} mood @param {string} text */
export const fetching = (mood, text) =>
  h("div", { class: "fetching", role: "status" }, mascot(mood, 1), h("p", null, text));

/** @type {any} */
let onStage = null;
/** Twiggy comes up from the lower edge for a moment. Clicks go through it. @param {Mood} mood @param {string} text @param {{ dish?: string, ms?: number }} [o] */
function cameo(mood, text, { dish, ms = 3200 } = {}) {
  onStage?.remove();
  const el = (onStage = h(
    "div",
    { class: "cameo", "aria-hidden": "true" },
    h("p", null, text),
    mascot(mood, 2, { ...(dish && { dish }) }),
  ));
  document.body.append(el);
  move(el, { transform: ["translateY(110%)", "translateY(-6%)", "translateY(0)"] }, { duration: 0.5 });
  window.setTimeout(() => {
    const leaving = move(el, { transform: ["translateY(0)", "translateY(110%)"] }, { duration: 0.24 });
    const gone = () => el.remove();
    if (leaving) Promise.resolve(leaving).then(gone, gone);
    else gone();
  }, ms);
}

/** Things fall from the top, once. @param {import("./art.js").Sprite[]} kinds @param {number} count @param {number} size @param {number} spin in degrees */
function shower(kinds, count, size, spin) {
  if (isStill() || !(/** @type {any} */ (window).Motion)) return;
  const box = h("div", { class: "petals", "aria-hidden": "true" });
  document.body.append(box);
  const falls = Array.from({ length: count }, (_, i) => {
    const el = pixels(/** @type {import("./art.js").Sprite} */ (kinds[i % kinds.length]), size);
    box.append(el);
    const x = Math.random() * innerWidth;
    const drift = (Math.random() - 0.5) * 160;
    return move(
      el,
      {
        transform: [
          `translate(${x}px, -90px) rotate(0deg)`,
          `translate(${x + drift}px, ${innerHeight * (0.55 + Math.random() * 0.5)}px) rotate(${(Math.random() - 0.5) * spin}deg)`,
        ],
        opacity: [1, 1, 0],
      },
      { duration: 1.5 + Math.random() * 0.9, delay: Math.random() * 0.35, ease: "easeOut" },
    );
  });
  Promise.allSettled(falls).then(() => box.remove());
}

/** The server placed an order. @param {boolean} first the user's first one @param {string[]} dishes @param {import("./art.js").Sprite[]} petals */
export function cheerOrder(first, dishes, petals) {
  shower(petals, 30, 2, 540);
  if (first) shower([...new Set(dishes)].map(food), 7, 2, 70);
  cameo("celebrate", first ? "Your first order is in!" : "Order placed!", { ms: first ? 4200 : 3000 });
}
/** The server says that an order has arrived. @param {string} dish @param {import("./art.js").Sprite[]} petals */
export function cheerDelivery(dish, petals) {
  shower(petals, 24, 2, 540);
  cameo("success", "Hot and fresh!", { dish, ms: 4200 });
}
