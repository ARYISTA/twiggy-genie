// Voice in the chat and on the home page: the microphone, what Genie hears, and the choice to have replies read aloud.
// Speech only fills the message box. The user reads it and presses Send, and from there it is a message like any other.
import { talkingHead, wear } from "./chat.js";
import {
  createListener,
  createSpeaker,
  createVoiceSettings,
  LISTEN_LANGUAGES,
  pickVoice,
  toSpeech,
} from "./speech.js";
import { icon } from "./stage.js";
import { app, keepDraft } from "./state.js";
import { $, dialog, fill, h, toast } from "./ui.js";

const browser = /** @type {any} */ (window);
const settings = createVoiceSettings(() => window.localStorage);

/** What the message box held before the last transcript, and what to say about that transcript. @type {{ box: any, before: string, note: string } | null} */
let ready = null;
/** The home page has its own message box. For a logged-in user the chat waits behind it. */
const atHome = () => !$("home").hidden;
/** The message box that is on the screen, with its microphone and its panel. */
const place = () => {
  const id = atHome() ? "home-" : "";
  return { box: $(`${id}text`), mic: $(`${id}mic`), panel: $(`${id}voice`) };
};
/** The transcript that still waits in the box on the screen. */
const waiting = () => (ready && ready.box === place().box ? ready : null);
/** The message that Genie is answering was spoken. */
let spoken = false;
/** @type {string} */
let permission = "unknown";
let startedAt = 0;

const listener = createListener({
  Recognition: browser.SpeechRecognition ?? browser.webkitSpeechRecognition,
  onChange: () => {
    render();
    const { phase } = listener.state;
    if (phase === "listening") wear("listen", "I am listening");
    else if (phase === "transcribing") wear("think", "Writing it down");
    else if (phase === "idle") wear(null);
  },
  onText: heard,
});
const speaker = createSpeaker({
  synth: browser.speechSynthesis,
  Utterance: browser.SpeechSynthesisUtterance,
  onChange: ({ speaking, failed }) => {
    if (speaking) wear("talk", "Talking");
    else wear(null);
    if (failed) toast("The reply could not be read aloud. The text is in the chat.");
    render();
  },
});

/** @type {Record<import("./speech.js").ListenProblem, [string, string]>} */
const PROBLEMS = {
  denied: [
    "The microphone is blocked",
    "Allow it for this page in your browser's address bar, then try again. You can always type.",
  ],
  "no-microphone": ["No microphone found", "Connect one and try again, or type your message."],
  network: [
    "The speech service did not answer",
    "Some browsers, such as Brave, have none. Use Google Chrome, or type. Already in Chrome? Check your connection.",
  ],
  "nothing-heard": ["I did not hear any words", "Press the microphone and try again, a little closer to it."],
  interrupted: ["Listening was interrupted", "Nothing was sent. Press the microphone to try again."],
  language: ["This browser cannot listen in this language", "Please type your message."],
  failed: ["Listening did not start", "Try again, or type your message."],
};

/** @returns {"IDLE" | "ASKING" | "LISTENING" | "TRANSCRIBING" | "READY_TO_SEND" | "PROCESSING" | "SPEAKING" | "ERROR"} */
function state() {
  const { phase, problem } = listener.state;
  if (phase === "asking") return "ASKING";
  if (phase === "listening") return "LISTENING";
  if (phase === "transcribing") return "TRANSCRIBING";
  if (problem) return "ERROR";
  if (speaker.speaking) return "SPEAKING";
  if (app.busy && !atHome()) return spoken ? "PROCESSING" : "IDLE";
  return waiting() ? "READY_TO_SEND" : "IDLE";
}

// ---------- From speech to the message box ----------

/** @param {string} text @param {{ unsure: boolean }} about */
function heard(text, { unsure }) {
  const { box } = place();
  if (!box) return;
  const before = box.value;
  box.value = [before.trim(), text].filter(Boolean).join(" ").slice(0, box.maxLength);
  // The home page hands its words over when they are sent. Until then the chat keeps its own.
  if (!atHome()) keepDraft(box.value);
  ready = {
    box,
    before,
    note: /\p{Script=Devanagari}/u.test(text)
      ? "Genie checks dish names, prices and allergies in English letters. Please retype those words."
      : unsure
        ? "I am not sure that I heard this right. Please read it carefully."
        : `Read it, change it if you like, then press ${atHome() ? "Ask Genie" : "Send"}.`,
  };
  render();
  // On a phone this would open the keyboard over the text.
  if (matchMedia("(pointer: fine)").matches) box.focus();
}
function takeBack() {
  const { box } = place();
  box.value = waiting()?.before ?? "";
  if (!atHome()) keepDraft(box.value);
  ready = null;
  render();
  box.focus();
}
/** The user changed the text by hand. */
export function edited() {
  if (waiting() && !place().box.value.trim()) ready = null;
  render();
}

function listen() {
  speaker.stop();
  startedAt = Date.now();
  listener.start(LISTEN_LANGUAGES[settings.get().tongue]);
}
function pressMicrophone() {
  const { phase } = listener.state;
  // The second half of a double click must not end what the first half began.
  if (phase !== "idle")
    return void (Date.now() - startedAt > 600 && phase === "listening" && listener.stop());
  if (settings.get().explained) return listen();
  const el = dialog(
    "",
    h("h2", null, "Talk to Twiggy"),
    h(
      "p",
      null,
      "Your browser turns your speech into text. Chrome and some other browsers send the sound to their own online speech service for this.",
    ),
    h(
      "p",
      null,
      "Twiggy keeps no recording. The microphone is on only while you see “Listening”, for one sentence at a time. Genie gets nothing until you send it.",
    ),
    h(
      "div",
      { class: "actions" },
      h("button", { onclick: () => el.close() }, "Not now"),
      h(
        "button",
        {
          class: "primary",
          "data-quiet": true,
          onclick: () => {
            settings.set({ explained: true });
            el.close();
            listen();
          },
        },
        "Use the microphone",
      ),
    ),
  );
}

// ---------- Called by the chat ----------

/** A message is on its way. Whatever was being said or heard is over. */
export function sending() {
  spoken = waiting() !== null;
  ready = null;
  listener.cancel();
  listener.dismiss();
  speaker.stop();
}
/** Closes the microphone and ends the reading, because the user leaves the chat. */
export function quiet() {
  listener.cancel();
  listener.dismiss();
  speaker.stop();
}
/** Forgets everything about this conversation. */
export function resetVoice() {
  quiet();
  ready = null;
  spoken = false;
  render();
}
/**
 * Reads a finished reply, if the user wants that. Only the final text comes here, never tool steps or a text that is
 * still changing. @param {string} reply @param {object} key the same one is read only once
 */
export function readAloud(reply, key) {
  const { aloud, voice } = settings.get();
  if (!aloud || listener.state.phase !== "idle" || document.hidden || atHome() || $("page-genie").hidden)
    return;
  const addresses = app.profile?.addresses ?? [];
  const secrets = [app.profile?.email ?? "", ...addresses.map((/** @type {any} */ a) => a.line)];
  speaker.speak(toSpeech(reply, secrets), { key, voice });
}

// ---------- What is shown ----------

/** Beside the message box. Nothing when this browser cannot listen. */
export const microphone = (id = "mic") =>
  listener.supported &&
  h("button", {
    type: "button",
    id,
    // Its click must not be the first thing the microphone hears.
    "data-quiet": true,
    onclick: pressMicrophone,
  });

export const voicePanel = (id = "voice") => h("section", { id, "aria-label": "Voice", hidden: true });

/** The panel's parts stay, so a button keeps the focus and the words are not read out again and again. @type {{ box: any, name: string, words: any } | null} */
let drawn = null;
export function render() {
  const now = state();
  const { box: text, mic, panel: box } = place();
  const { interim, hearing, problem } = listener.state;
  if (mic) {
    const on = now === "LISTENING";
    const blocked = permission === "denied";
    mic.disabled = (app.busy && !atHome()) || !app.options?.genie;
    mic.setAttribute("aria-pressed", String(on));
    const label = on
      ? "Stop listening"
      : blocked
        ? "Speak your message. The microphone is blocked"
        : "Speak your message";
    if (mic.getAttribute("aria-label") !== label) {
      mic.setAttribute("aria-label", label);
      mic.title = label;
      fill(mic, icon(blocked && !on ? "micoff" : "mic"));
    }
  }
  if (!box) return void (drawn = null);
  box.dataset.voice = now;
  box.classList.toggle("hearing", hearing);
  box.hidden = now === "IDLE";
  const name = `${now} ${problem} ${waiting()?.note} ${permission}`;
  if (!drawn || drawn.box !== box || drawn.name !== name || !box.childElementCount) {
    const held = box.contains(document.activeElement);
    const button = (/** @type {string} */ text, /** @type {() => void} */ onclick, cls = "") =>
      h("button", { type: "button", class: cls, "data-quiet": true, onclick }, text);
    const cancel = button("Cancel", () => listener.cancel());
    const [title, more, ...buttons] = /** @type {[string, string, ...any[]]} */ (
      now === "ASKING"
        ? [
            "Waiting for the microphone",
            permission === "granted" ? "" : "Your browser may ask for permission. Choose Allow.",
            cancel,
          ]
        : now === "LISTENING"
          ? ["Listening", "", button("Done", () => listener.stop(), "primary"), cancel]
          : now === "TRANSCRIBING"
            ? ["Writing it down", "The microphone is closing.", cancel]
            : now === "READY_TO_SEND"
              ? ["Is this right?", waiting()?.note ?? "", button("Remove", takeBack)]
              : now === "PROCESSING"
                ? ["Genie is working", ""]
                : now === "SPEAKING"
                  ? ["Reading aloud", "", button("Stop", () => speaker.stop(), "primary")]
                  : now === "ERROR" && problem
                    ? [...PROBLEMS[problem], button("Close", () => listener.dismiss())]
                    : ["", ""]
    );
    const words = h("p", { class: "heard" });
    const wave = h(
      "div",
      { class: "wave", "aria-hidden": "true" },
      Array.from({ length: 9 }, () => h("i")),
    );
    fill(
      box,
      h("div", { class: "face" }, talkingHead()),
      h("div", null, h("div", { role: "status" }, h("b", null, title), more && h("p", null, more)), words),
      ["LISTENING", "SPEAKING"].includes(now) && wave,
      buttons.length > 0 && h("div", { class: "actions" }, buttons),
    );
    drawn = { box, name, words };
    if (held) (box.querySelector("button") ?? text)?.focus();
  }
  const heardSoFar = now === "LISTENING" || now === "TRANSCRIBING" ? interim : "";
  if (drawn.words.textContent !== heardSoFar) drawn.words.textContent = heardSoFar;
}

/** An example in the way the user speaks. @type {Record<string, { english: string, hinglish: string }>} */
const EXAMPLES = {
  text: { english: "What are you craving?", hinglish: "Ek masala dosa add kar do" },
  "home-text": { english: "Dosa under ₹300, no peanuts", hinglish: "₹300 ke andar dosa, no peanuts" },
};
/** Shows the chosen language in the chat and on the home page. */
export function showTongue() {
  const { tongue } = settings.get();
  for (const b of document.querySelectorAll("[data-tongue]"))
    b.setAttribute("aria-pressed", String(/** @type {HTMLElement} */ (b).dataset.tongue === tongue));
  for (const [id, example] of Object.entries(EXAMPLES)) {
    const box = $(id);
    if (box) box.placeholder = example[listener.supported ? tongue : "english"];
  }
}
/** English or Hinglish. Nothing when this browser cannot listen. */
export function tongues() {
  if (!listener.supported) return false;
  const buttons = /** @type {const} */ ([
    ["english", "English"],
    ["hinglish", "Hinglish"],
  ]).map(([id, name]) =>
    h(
      "button",
      { type: "button", "data-tongue": id, onclick: () => (settings.set({ tongue: id }), showTongue()) },
      name,
    ),
  );
  return h("div", { class: "tongues", role: "group", "aria-label": "I speak" }, buttons);
}

/** Under the message box: how the user speaks, and whether Genie does. */
export function voiceOptions() {
  const aloud = h(
    "button",
    {
      type: "button",
      class: "switch",
      role: "switch",
      "data-quiet": true,
      onclick: () => {
        const on = !settings.get().aloud;
        settings.set({ aloud: on });
        if (on) say("I will read my replies aloud.");
        else speaker.stop();
        show();
      },
    },
    h("span", null, "Read aloud", h("span", { class: "unseen" }, " Genie's replies")),
    h("i", { "aria-hidden": "true" }),
  );
  const choice = h("select", {
    "aria-label": "Voice",
    onchange: () => {
      settings.set({ voice: choice.value });
      say("This is how I sound.");
      show();
    },
  });
  const hint = h("small", { class: "hint" });
  const say = (/** @type {string} */ text) => {
    listener.cancel();
    speaker.speak(text, { key: {}, voice: settings.get().voice });
  };
  function show() {
    const now = settings.get();
    showTongue();
    aloud.setAttribute("aria-checked", String(now.aloud));
    const all = speaker.voices();
    const useful = all.filter((v) => /^(en|hi)\b/i.test(v.lang.replace("_", "-")));
    const automatic = pickVoice(all);
    fill(
      choice,
      h("option", { value: "" }, automatic ? `Automatic: ${automatic.name}` : "Automatic"),
      (useful.length ? useful : all).map((v) =>
        h("option", { value: v.voiceURI }, `${v.name} (${v.lang}${v.localService ? "" : ", online"})`),
      ),
    );
    // A voice that is gone falls back to the automatic one, but the choice is kept for when it returns.
    choice.value = all.some((v) => v.voiceURI === now.voice) ? now.voice : "";
    choice.hidden = !now.aloud || !all.length;
    const used = pickVoice(all, now.voice);
    hint.textContent = !now.aloud
      ? ""
      : !used
        ? "This device offers no voice yet, so replies may stay silent."
        : [
            !/^(en|hi).IN$/i.test(used.lang) && "No Indian voice is in use, so Hindi words may sound wrong.",
            !used.localService && "This voice sends the reply's text to your browser's online service.",
          ]
            .filter(Boolean)
            .join(" ");
  }
  if (speaker.supported && browser.speechSynthesis.addEventListener) {
    browser.speechSynthesis.removeEventListener("voiceschanged", refreshVoices);
    browser.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
  }
  refreshOptions = show;
  queueMicrotask(show);
  return h(
    "div",
    { class: "voice-options" },
    tongues() ||
      h("small", { class: "hint" }, "This browser cannot turn speech into text. Typing works as always."),
    speaker.supported && [aloud, choice, hint],
  );
}
let refreshOptions = () => {};
const refreshVoices = () => refreshOptions();

// ---------- The microphone never stays on unseen ----------

document.addEventListener("visibilitychange", () => {
  if (document.hidden && listener.state.phase !== "asking") listener.cancel();
});
window.addEventListener("pagehide", quiet);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (listener.state.phase !== "idle") listener.cancel();
  else if (speaker.speaking) speaker.stop();
});
// Only tells what the browser already decided. It does not open the microphone.
navigator.permissions
  ?.query({ name: /** @type {PermissionName} */ ("microphone") })
  .then((status) => {
    const update = () => {
      permission = status.state;
      render();
    };
    status.addEventListener("change", update);
    update();
  })
  .catch(() => {});
