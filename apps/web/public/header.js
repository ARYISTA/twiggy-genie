// Parts of every page's top: Twiggy's name, which leads home, and the sound settings.
import { isHome } from "./app.js";
import { headShot, hop } from "./mascot.js";
import { icon, isStill } from "./stage.js";
import { sound } from "./sound.js";
import { app } from "./state.js";
import { fill, h } from "./ui.js";
import { voiceOptions } from "./voice.js";

/** @param {{ onclick?: () => void }} [o] */
export const brand = ({ onclick } = {}) =>
  h(
    "a",
    {
      class: "logo",
      href: "#/",
      title: "Home",
      onclick: (/** @type {MouseEvent} */ e) => {
        onclick?.();
        if (!isHome()) return;
        // Already there, so the address would not change.
        e.preventDefault();
        window.scrollTo({ top: 0, behavior: isStill() ? "auto" : "smooth" });
        const link = /** @type {Element} */ (e.currentTarget);
        hop(link.querySelector(".pixels"));
      },
    },
    headShot(),
    h("span", null, "Twiggy Genie"),
    h("span", { class: "unseen" }, ", home"),
  );

/** @type {any} */
let panel = null;
/** Filled when the menu opens, because it depends on who is signed in and on the voices of the device. */
const speech = h("div", { class: "speech" });
function settings() {
  const toggle = h(
    "button",
    {
      type: "button",
      class: "switch",
      role: "switch",
      onclick: () => {
        sound.set({ on: !sound.settings.on });
        // This is the user's own click, so the browser allows sound from here on.
        sound.unlock();
        sound.play("add_to_cart");
      },
    },
    h("span", null, "Sound effects"),
    h("i", { "aria-hidden": "true" }),
  );
  const slider = h("input", {
    type: "range",
    min: 0,
    max: 100,
    step: 5,
    oninput: () => sound.set({ volume: Number(slider.value) / 100 }),
    onchange: () => sound.play("add_to_cart"),
  });
  const el = h(
    "div",
    { id: "sound", popover: "auto", role: "group", "aria-label": "Sound and voice settings" },
    toggle,
    h("label", null, "Volume", slider),
    h("p", { class: "hint" }, "Short effects only. There is no music."),
    speech,
  );
  const show = (/** @type {{ on: boolean, volume: number }} */ { on, volume }) => {
    toggle.setAttribute("aria-checked", String(on));
    slider.disabled = !on;
    const value = String(Math.round(volume * 100));
    if (slider.value !== value) slider.value = value;
  };
  show(sound.settings);
  sound.onChange(show);
  document.body.append(el);
  return el;
}
export function soundButton() {
  panel ??= settings();
  const el = h("button", {
    type: "button",
    class: "sound-button",
    popovertarget: "sound",
    onclick: () => {
      fill(speech, app.profile && app.options.genie && voiceOptions());
      const box = el.getBoundingClientRect();
      panel.style.top = `${Math.round(box.bottom + 10)}px`;
      panel.style.left = `${Math.round(Math.max(10, Math.min(box.right - 300, innerWidth - 310)))}px`;
    },
  });
  const show = (/** @type {{ on: boolean }} */ { on }) =>
    fill(
      el,
      icon(on ? "sound" : "mute"),
      h("span", { class: "unseen" }, `Sound and voice. Effects are ${on ? "on" : "off"}`),
    );
  show(sound.settings);
  const stop = sound.onChange((now) => (el.isConnected ? show(now) : void stop()));
  return el;
}
