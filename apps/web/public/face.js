// Genie's face in the chat, and the words beside it. Other pages and the voice can change it for a while.
import { genie, genieHead } from "./art.js";
import { hop, pose } from "./mascot.js";
import { alive, isStill } from "./stage.js";
import { app } from "./state.js";
import { $ } from "./ui.js";

/** @type {import("./art.js").Mood} */
let mood = "idle";
let moodTimer = 0;
let saying = "";
/** @param {import("./art.js").Mood} next @param {string} [says] @param {number} [backAfterMs] */
export function feel(next, says = "Ready for your order", backAfterMs = 0) {
  const changed = mood !== next;
  mood = next;
  saying = says;
  clearTimeout(moodTimer);
  if (backAfterMs) moodTimer = window.setTimeout(() => feel("idle"), backAfterMs);
  const line = $("genie-says");
  if (line && line.textContent !== says) line.textContent = says;
  if (changed && next !== "idle") document.querySelectorAll(".genie-now").forEach(hop);
  // The slow clock is off for people who asked for less motion, but the face still tells the state.
  if (isStill())
    document
      .querySelectorAll(".genie-now")
      .forEach((el) => faces(el)(0).paintOn(/** @type {HTMLCanvasElement} */ (el)));
}
const faces = (/** @type {Element} */ el) => (el.classList.contains("whole") ? whole : head);
export const whole = (/** @type {number} */ f) => genie(mood, pose(mood, f));
export const head = (/** @type {number} */ f) => genieHead(mood, pose(mood, f));

/** Genie's face before it began to listen or talk. @type {[import("./art.js").Mood, string] | null} */
let beneath = null;
/** Listening and talking cover the face for as long as they last. Null brings it back. @param {import("./art.js").Mood | null} next @param {string} [says] */
export function wear(next, says = "") {
  if (next) {
    // A celebration would have ended by itself.
    beneath ??= moodTimer && mood !== "idle" ? ["idle", "Ready for your order"] : [mood, saying];
    feel(next, says);
  } else if (beneath) {
    const [before, words] = beneath;
    beneath = null;
    feel(before, words);
  }
}
export const talkingHead = () => alive(head, 1, "genie-now");

/** Genie notices something outside the chat. Its own work comes first. @param {import("./art.js").Mood} next @param {string} says @param {number} ms */
export function react(next, says, ms) {
  if (!app.busy && !beneath && !document.querySelector(".choices")) feel(next, says, ms);
}
