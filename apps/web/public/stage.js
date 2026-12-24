// Puts pixel art on the page and moves things. Movement uses Motion (motion.dev). Every page also works without it.
import { sign, Sprite } from "./art.js";

const still = matchMedia("(prefers-reduced-motion: reduce)");
export const isStill = () => still.matches;
const EASE = [0.2, 0.8, 0.2, 1];

/** @param {string} [cls] */
function canvas(cls = "") {
  const el = document.createElement("canvas");
  el.className = `pixels ${cls}`;
  el.setAttribute("aria-hidden", "true");
  return el;
}
/** One drawing. Each of its pixels covers `scale` × `scale` pixels of the page. @param {Sprite} sprite @param {number} [scale] @param {string} [cls] */
export function pixels(sprite, scale = 2, cls = "") {
  const el = canvas(cls);
  sprite.paintOn(el);
  el.style.width = `${sprite.w * scale}px`;
  el.style.height = `${sprite.h * scale}px`;
  return el;
}
/** @type {Map<string, Sprite>} */
const signs = new Map();
/** @param {Parameters<typeof sign>[0]} name @param {number} [scale] */
export function icon(name, scale = 1) {
  let sprite = signs.get(name);
  if (!sprite) signs.set(name, (sprite = sign(name)));
  return pixels(sprite, scale, "icon");
}

/** A drawing that fills its box and is painted again when the box changes. @param {string} cls @param {(w: number, h: number) => Sprite} paint @param {number | ((width: number) => number)} [scale] @returns {any} */
export function scene(cls, paint, scale = 2) {
  const box = document.createElement("div");
  box.className = `scene ${cls}`;
  const el = canvas();
  // An empty canvas has a size of its own, and the page would jump when the picture comes.
  el.hidden = true;
  box.append(el);
  let last = "";
  const draw = () => {
    if (!box.isConnected || !box.clientWidth) return;
    const k = typeof scale === "number" ? scale : scale(box.clientWidth);
    const w = Math.ceil(box.clientWidth / k);
    const h = Math.ceil(box.clientHeight / k);
    if (last === `${w} ${h} ${k}`) return;
    last = `${w} ${h} ${k}`;
    paint(w, h).paintOn(el);
    el.hidden = false;
    el.style.width = `${w * k}px`;
    el.style.height = `${h * k}px`;
    box.dispatchEvent(new CustomEvent("drawn", { detail: { w, h, k } }));
  };
  new ResizeObserver(draw).observe(box);
  return Object.assign(box, {
    /** @param {(w: number, h: number) => Sprite} next */
    repaint: (next) => {
      paint = next;
      last = "";
      draw();
    },
  });
}

// One slow clock for all moving sprites. It stops for hidden tabs and for people who asked for less motion.
/** @type {Map<HTMLCanvasElement, { paint: (frame: number) => Sprite | null, shown: Sprite | null }>} */
const moving = new Map();
let frame = 0;
window.setInterval(() => {
  if (document.hidden || still.matches) return;
  frame++;
  for (const [el, one] of moving) {
    if (!el.isConnected) moving.delete(el);
    if (!el.isConnected || !el.checkVisibility()) continue;
    const next = one.paint(frame);
    // Poses are shared, so the same object means the same picture.
    if (next && next !== one.shown) next.paintOn(el);
    one.shown = next;
  }
}, 220);
/** @param {(frame: number) => Sprite | null} paint returns null when nothing changed @param {number} scale @param {string} [cls] */
export function alive(paint, scale, cls = "") {
  const el = pixels(paint(0) ?? new Sprite(1, 1), scale, cls);
  // Added a moment later, because it is not on the page yet.
  requestAnimationFrame(() => moving.set(el, { paint, shown: null }));
  return el;
}

/** @param {Element} target @param {Record<string, any>} keyframes @param {Record<string, any>} [options] */
export function move(target, keyframes, options = {}) {
  const lib = /** @type {any} */ (window).Motion;
  if (!lib || still.matches) return null;
  // Motion fails on elements that are not shown. Movement is never worth an error in the work that started it.
  if (!target.checkVisibility()) return null;
  try {
    return lib.animate(target, keyframes, { duration: 0.28, ease: EASE, ...options });
  } catch {
    return null;
  }
}
/** Ends all movement in a part of the page that is about to be hidden. @param {Element} el */
export const settle = (el) => el.getAnimations({ subtree: true }).forEach((a) => a.cancel());
/** A page, message or dialog that has just appeared. @param {Element} el @param {number} [delay] */
export const reveal = (el, delay = 0) =>
  move(el, { opacity: [0, 1], transform: ["translateY(12px)", "translateY(0)"] }, { delay });
/** A new set of cards: the first ones follow each other, the rest are simply there. @param {Element[]} list */
export const cascade = (list) => list.slice(0, 9).forEach((el, i) => reveal(el, i * 0.035));
/** @param {Element | null} el */
export const pop = (el) => el && move(el, { transform: ["scale(1.35)", "scale(1)"] }, { duration: 0.32 });

/** A copy of a drawing travels to an element, which then reacts. @param {DOMRect} a where it starts @param {Element | null | undefined} to @param {Sprite} sprite */
export function fly(a, to, sprite) {
  if (!to || still.matches || !(/** @type {any} */ (window).Motion)) return;
  const b = to.getBoundingClientRect();
  if (!b.width) return;
  const el = pixels(sprite, 2, "flying");
  document.body.append(el);
  const place = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ k) =>
    `translate(${Math.round(x - sprite.w)}px, ${Math.round(y - sprite.h)}px) scale(${k})`;
  const [ax, ay] = [a.left + a.width / 2, a.top + a.height / 2];
  const [bx, by] = [b.left + b.width / 2, b.top + b.height / 2];
  const done = () => {
    el.remove();
    pop(to);
    burst(bx, by);
  };
  Promise.resolve(
    move(
      el,
      {
        transform: [place(ax, ay, 1), place((ax + bx) / 2, Math.min(ay, by) - 70, 0.9), place(bx, by, 0.3)],
        opacity: [1, 1, 0.4],
      },
      { duration: 0.6, ease: "easeInOut" },
    ),
  ).then(done, done);
}

/** Marigold petals, seen from above. */
export const petals = () =>
  [
    ["#ef8c18", "#ffd564"],
    ["#cf3428", "#fb8a62"],
    ["#2f8742", "#8dcc5c"],
  ].map((colours) => new Sprite(7, 7).ball(3, 3, 3, 2.6, colours, { lift: 0.5 }).outline());

/** Eight crumbs jump out of a point. @param {number} x @param {number} y */
function burst(x, y) {
  const box = document.createElement("div");
  box.className = "petals";
  document.body.append(box);
  const kinds = petals();
  const jumps = Array.from({ length: 8 }, (_, i) => {
    const el = pixels(/** @type {Sprite} */ (kinds[i % 3]), 1);
    box.append(el);
    const turn = (i / 8) * Math.PI * 2;
    const [dx, dy] = [Math.cos(turn) * 34, Math.sin(turn) * 28];
    return move(
      el,
      {
        transform: [`translate(${x}px, ${y}px)`, `translate(${x + dx}px, ${y + dy}px)`],
        opacity: [1, 0],
      },
      { duration: 0.4 },
    );
  });
  Promise.allSettled(jumps).then(() => box.remove());
}
