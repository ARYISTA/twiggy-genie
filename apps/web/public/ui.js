// Building blocks of every page. Text is always set as text, never as HTML.
import { ApiError } from "./api.js";
import { sound } from "./sound.js";
import { reveal } from "./stage.js";

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props]
 * @param {...any} children
 * @returns {any}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key === "value" || key === "checked" || key === "disabled") /** @type {any} */ (el)[key] = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  fill(el, children);
  return el;
}
/** Replaces what an element holds. Lists may be nested, and empty values are left out. @param {Element} el @param {...any} children */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}
export const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

export const rupees = (/** @type {number} */ n) => `₹${n.toLocaleString("en-IN")}`;
export const words = (/** @type {string} */ s) => {
  const text = s.replaceAll("_", " ").toLowerCase();
  return text[0]?.toUpperCase() + text.slice(1);
};
export const plural = (/** @type {number} */ n, /** @type {string} */ one, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;
export const time = (/** @type {string} */ iso) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
export const DIET = /** @type {Record<string, string>} */ ({
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-vegetarian",
});

/** Takes away the buttons under Genie's question. */
export function forgetChoices() {
  document.querySelectorAll(".choices").forEach((el) => el.remove());
  document.querySelectorAll(".waiting").forEach((el) => el.classList.remove("waiting"));
}

let toastTimer = 0;
export function toast(/** @type {string} */ message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("shown");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("shown"), 5000);
}
/** Tells people who use a screen reader what others can see. @param {string} message */
export function announce(message) {
  const el = $("announcer");
  el.textContent = "";
  // A change is read aloud, so the same words twice need a moment without any.
  setTimeout(() => (el.textContent = message), 50);
}

const nameOf = (/** @type {Element} */ el) => el.getAttribute("aria-label") ?? el.textContent;
/**
 * Call it before drawing a part of the page again, and the function it returns afterwards. If the control that had the
 * focus was replaced, its successor with the same name gets the focus, or else the nearest heading.
 */
export function keepFocus() {
  const held = document.activeElement;
  // Taken now, because a control that is not on the page any more has no surroundings.
  /** @type {Element[]} */
  const areas = [];
  for (let el = held?.parentElement?.closest("[id], .tracker"); el;)
    (areas.push(el), (el = el.parentElement?.closest("[id], .tracker")));
  return () => {
    if (!held || held.isConnected || document.activeElement !== document.body) return;
    const same = [...(areas[0]?.querySelectorAll("button, a[href], input, select, textarea") ?? [])].find(
      (el) => nameOf(el) === nameOf(held) && !el.matches(":disabled"),
    );
    const heading = areas.map((el) => el.querySelector('[tabindex="-1"]')).find(Boolean);
    /** @type {HTMLElement | undefined} */ (same ?? heading)?.focus({ preventScroll: true });
  };
}

export const messageOf = (/** @type {unknown} */ e) => {
  if (!(e instanceof ApiError)) {
    console.error(e);
    return "Something went wrong. Try again.";
  }
  const issue = /** @type {any} */ (e.details)?.issues?.[0];
  return issue ? `${words(issue.field || "Form")}: ${issue.message}` : e.message;
};

/**
 * Runs work for one button or form and shows what went wrong. The buttons are only marked as disabled, because one that
 * really is would lose the focus. @param {any} el @param {() => Promise<void>} work
 */
export async function during(el, work) {
  if (el.disabled || el.getAttribute("aria-busy") === "true") return;
  /** @type {Element[]} */
  const buttons =
    el.tagName === "FORM" ? [...el.querySelectorAll("button")] : el.tagName === "BUTTON" ? [el] : [];
  buttons.forEach((b) => b.setAttribute("aria-disabled", "true"));
  const error = el.querySelector?.(".error");
  if (error) error.textContent = "";
  el.setAttribute("aria-busy", "true");
  try {
    await work();
  } catch (e) {
    sound.play("error");
    if (error) error.textContent = messageOf(e);
    else toast(messageOf(e));
  } finally {
    el.removeAttribute("aria-busy");
    buttons.forEach((b) => b.removeAttribute("aria-disabled"));
  }
}

/** @param {string} kind @param {any[]} children */
export function dialog(kind, ...children) {
  // The browser gives the focus back, but not when the button behind the dialog was drawn again.
  const restore = keepFocus();
  const el = h("dialog", { class: `sheet ${kind}`, onclose: () => (el.remove(), restore()) }, children);
  const heading = el.querySelector("h2");
  if (heading) {
    heading.id = "dialog-title";
    el.setAttribute("aria-labelledby", heading.id);
  }
  // A click on the darkened page around it closes it, like Escape.
  el.addEventListener("pointerdown", (/** @type {PointerEvent} */ e) => {
    const box = el.getBoundingClientRect();
    const inside =
      e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    if (e.target === el && !inside) el.close();
  });
  document.body.append(el);
  el.showModal();
  reveal(el);
  return el;
}

/** `**bold**` inside a line. @param {string} text */
const inline = (text) =>
  text
    .split(/\*\*(.+?)\*\*/g)
    .map((part, i) => (i % 2 ? h("strong", null, part) : part.replace(/\*(\S[^*]*)\*/g, "$1")));

/** The small part of Markdown that Genie uses: paragraphs, lists, tables and bold. @param {string} text */
export function rich(text) {
  /** @type {any[]} */
  const out = [];
  /** @type {any} */
  let block = null;
  for (const line of text.split("\n")) {
    const item = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    const row = /^\s*\|(.+)\|\s*$/.exec(line);
    if (item) {
      const tag = item[1] ? "OL" : "UL";
      if (block?.tagName !== tag)
        out.push((block = h(tag.toLowerCase(), item[1] ? { start: item[1] } : null)));
      block.append(h("li", null, inline(item[2] ?? "")));
    } else if (row) {
      const cells = (row[1] ?? "").split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      const head = block?.tagName !== "TABLE";
      if (head) out.push(h("div", { class: "scroll" }, (block = h("table"))));
      block.append(
        h(
          "tr",
          null,
          cells.map((c) => h(head ? "th" : "td", null, inline(c))),
        ),
      );
    } else if (!line.trim()) block = null;
    else {
      const plain = line.replace(/^#+\s*/, "");
      if (block?.tagName !== "P") out.push((block = h("p", null, inline(plain))));
      else block.append(h("br"), ...inline(plain));
    }
  }
  return out;
}
