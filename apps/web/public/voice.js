// Voice in the chat: the microphone, what Genie hears, and the choice to have replies read aloud.
// Speech only fills the message box. The user reads it and presses Send, and from there it is a message like any other.
import { talkingHead, wear } from "./chat.js";
import { canRecord, createLiveListener, openMicrophone, reasonOf } from "./ears.js";
import { createPlayer } from "./player.js";
import { readable } from "./roman.js";
import {
  createListener,
  createSpeaker,
  createVoiceSettings,
  LISTEN_LANGUAGES,
  pickVoice,
  pieces,
  toSpeech,
} from "./speech.js";
import { icon } from "./stage.js";
import { api, app, keepDraft } from "./state.js";
import { $, dialog, fill, h, toast } from "./ui.js";

const browser = /** @type {any} */ (window);
const settings = createVoiceSettings(() => window.localStorage);

/** What the message box held before the last transcript, and what to say about that transcript. @type {{ before: string, unsure: boolean, note: string } | null} */
let ready = null;
/** @type {string} */
let permission = "unknown";
let startedAt = 0;

/** The server's speech service has no more allowance, so it is not asked again until the page is loaded again. */
let serviceDown = false;
/** It failed just now. The next recording uses the browser's own recogniser, and the one after that tries again. */
let restService = false;
const hears = {
  onChange: () => {
    render();
    const { phase } = listener.state;
    if (phase === "listening") wear("listen", "I am listening");
    else if (phase === "transcribing") wear("think", "Writing it down");
    else if (phase === "idle") wear(null);
  },
  onText: heard,
};
const own = createListener({
  Recognition: browser.SpeechRecognition ?? browser.webkitSpeechRecognition,
  ...hears,
});
const live = createLiveListener({
  supported: canRecord,
  microphone: openMicrophone,
  ticket: api.listen,
  transcribe: api.transcribe,
  Socket: WebSocket,
  onDown: (reason) => {
    if (reason === "quota" || reason === "setup") serviceDown = true;
    else restService = own.supported;
  },
  ...hears,
});
/** Only for signed-in users, because the service has a daily limit. */
const useService = () => Boolean(app.options?.voice?.listen && app.profile && live.supported && !serviceDown);
export const canListen = () => own.supported || useService();
/** The one that is listening, or did so last. @type {typeof own | typeof live} */
let listener = own;

const speaker = createSpeaker({
  synth: browser.speechSynthesis,
  Utterance: browser.SpeechSynthesisUtterance,
  onChange: ({ failed }) => {
    showReading();
    if (failed) toast("The reply could not be read aloud. The text is in the chat.");
  },
  onPhase: showReading,
});
const player = createPlayer({
  context: () => new AudioContext(),
  sound: api.speech,
  onChange: showReading,
  onPhase: showReading,
});
/** The server's voice has refused. The browser's voice then reads. */
let voiceDown = false;
const hasTwiggy = () => Boolean(app.options?.voice?.speak && app.profile && !voiceDown);
const isSpeaking = () => speaker.speaking || player.speaking;
/** @typedef {{ button: any, text: () => string }} Reading */
/** The reply that is read, or was read last, and its button. @type {Reading | null} */
let reading = null;
const phase = () => (player.speaking ? player.phase : speaker.phase);
/** Goes up with every text and every stop, so that a voice that answers late does not start. */
let turn = 0;
function stopSpeaking() {
  turn++;
  player.stop();
  speaker.stop();
}
/** What the server reads at most in one piece. */
const MOST_SPOKEN = 900;
/** Twiggy's voice if the server has one and the user chose no other. Otherwise the browser's. @param {string} text */
async function speak(text) {
  const mine = turn;
  const { voice } = settings.get();
  if (hasTwiggy() && !voice) {
    const parts = pieces(text, MOST_SPOKEN);
    const over = await player.speak(parts.length > 1 ? `${parts[0]} …` : (parts[0] ?? ""));
    if (over.how === "blocked")
      return toast("Your browser blocked the sound. Press the speaker beside the reply to hear it.");
    if (over.how !== "failed" || mine !== turn) return;
    const reason = reasonOf(over.error);
    voiceDown = reason === "quota" || reason === "setup";
    if (speaker.supported)
      toast("Twiggy's own voice is not available now. Your browser's voice reads instead.");
    else return toast("The reply could not be read aloud. The text is in the chat.");
    refreshOptions();
  }
  speaker.speak(text, { key: {}, voice });
}

/** What the button of a reply shows and does in each phase. */
const READER = /** @type {const} */ ({
  idle: ["sound", "Read this reply aloud"],
  loading: ["sound", "Getting the voice. Press to stop"],
  playing: ["pause", "Pause reading"],
  paused: ["play", "Go on reading"],
});
/** @param {any} button @param {keyof typeof READER} now */
function draw(button, now) {
  if (button.dataset.phase === now) return;
  button.dataset.phase = now;
  const [sign, label] = READER[now];
  button.setAttribute("aria-label", label);
  button.title = label;
  fill(button, icon(sign));
}
function showReading() {
  const now = phase();
  if (reading) draw(reading.button, now);
  // The microphone has its own face.
  if (listener.state.phase === "idle") wear(now === "playing" ? "talk" : null, "Talking");
}
/** Only one reply is read at a time. @param {Reading} next */
function read(next) {
  stopSpeaking();
  reading = next;
  const text = next.text();
  if (text) void speak(text);
}
/** The small speaker beside a finished reply. Nothing when this device cannot speak. @param {string} reply */
export function reader(reply) {
  if (!speaker.supported && !hasTwiggy()) return false;
  const button = h("button", {
    type: "button",
    class: "reader",
    onclick: () => {
      if (listener.state.phase !== "idle") return toast("The microphone is on. Finish or cancel that first.");
      const now = reading === mine ? phase() : "idle";
      if (now === "loading") stopSpeaking();
      else if (now === "playing") (player.pause(), speaker.pause());
      else if (now === "paused") (player.resume(), speaker.resume());
      else read(mine);
    },
  });
  /** @type {Reading} */
  const mine = { button, text: () => spokenText(reply) };
  readers.set(button, mine);
  draw(button, "idle");
  return button;
}
/** @type {WeakMap<Element, Reading>} */
const readers = new WeakMap();

/** @type {Record<import("./speech.js").ListenProblem, [string, string]>} */
const PROBLEMS = {
  denied: [
    "The microphone is blocked",
    "Allow it for this page in your browser's address bar, then try again. You can always type.",
  ],
  "no-microphone": ["No microphone found", "Connect one and try again, or type your message."],
  network: [
    "The speech service did not answer",
    "Some browsers, such as Brave, have none of their own. Use Google Chrome, or type. Already in Chrome? Check your connection.",
  ],
  "nothing-heard": ["I did not hear any words", "Press the microphone and try again, a little closer to it."],
  interrupted: ["Listening was interrupted", "Nothing was sent. Press the microphone to try again."],
  language: ["This browser cannot listen in this language", "Please type your message."],
  "in-use": ["The microphone is busy", "Another app may be using it. Close that app and try again, or type."],
  service: ["Twiggy's hearing had a problem", "The recording could not be written down."],
  quota: ["Twiggy has listened enough for today", "The free allowance for speech is used up."],
  failed: ["Listening did not start", "Try again, or type your message."],
};

/** What to say about a problem, and what the user can do now. @param {import("./speech.js").ListenProblem} problem */
function explain(problem) {
  const [title, more] = PROBLEMS[problem];
  if (problem === "service" || problem === "quota")
    return [
      title,
      `${more} ${own.supported ? "Press the microphone again to use your browser's own, or type." : "Please type your message."}`,
    ];
  return [title, more];
}

/** @returns {"IDLE" | "ASKING" | "LISTENING" | "TRANSCRIBING" | "READY_TO_SEND" | "ERROR"} */
function state() {
  const { phase, problem } = listener.state;
  if (phase === "asking") return "ASKING";
  if (phase === "listening") return "LISTENING";
  if (phase === "transcribing") return "TRANSCRIBING";
  if (problem) return "ERROR";
  if (app.busy) return "IDLE";
  return ready ? "READY_TO_SEND" : "IDLE";
}

// ---------- From speech to the message box ----------

/** Hinglish is easier to read in English letters, also when the service wrote each language in its own. @param {string} text */
const inOneScript = (text) => (settings.get().tongue === "hinglish" ? readable(text) : text);
/** @param {string} text @param {{ unsure: boolean }} about */
function heard(text, { unsure }) {
  const box = $("text");
  if (!box) return;
  const before = box.value;
  const whole = [before.trim(), inOneScript(text)].filter(Boolean).join(" ");
  box.value = whole.slice(0, box.maxLength);
  keepDraft(box.value);
  ready = {
    before,
    unsure,
    note:
      whole.length > box.maxLength
        ? "That was too long for one message, so the end is missing. Please shorten it."
        : unsure
          ? "I may have misheard. Read it before you send it."
          : "Change it if you like, then press Send.",
  };
  render();
  // On a phone this would open the keyboard over the text.
  if (matchMedia("(pointer: fine)").matches) box.focus();
}
function takeBack() {
  const box = $("text");
  box.value = ready?.before ?? "";
  keepDraft(box.value);
  ready = null;
  render();
  box.focus();
}
/** The user changed the text by hand. */
export function edited() {
  if (ready && !$("text").value.trim()) ready = null;
  render();
}

function listen() {
  stopSpeaking();
  startedAt = Date.now();
  const { tongue } = settings.get();
  listener.dismiss();
  listener = useService() && !restService ? live : own;
  restService = false;
  listener.start(listener === live ? tongue : LISTEN_LANGUAGES[tongue]);
}
function pressMicrophone() {
  const { phase } = listener.state;
  // The second half of a double click must not end what the first half began.
  if (phase !== "idle")
    return void (Date.now() - startedAt > 600 && phase === "listening" && listener.stop());
  stopSpeaking();
  player.unlock();
  const service = useService() && !restService;
  if (settings.get()[service ? "explainedService" : "explained"]) return listen();
  const el = dialog(
    "",
    h("h2", null, "Talk to Twiggy"),
    h(
      "p",
      null,
      service
        ? "ElevenLabs, an online speech service, turns your speech into text. Your browser sends the sound there while you speak. If that fails, it goes through Twiggy's server instead."
        : "Your browser turns your speech into text. Chrome and some other browsers send the sound to their own online speech service for this.",
    ),
    h(
      "p",
      null,
      "Twiggy keeps no recording. The microphone is on only while you see “Listening”. It closes when you press Done or stop speaking. Genie gets nothing until you send it.",
    ),
    tongues(),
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
            settings.set(service ? { explainedService: true } : { explained: true });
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
  ready = null;
  listener.cancel();
  listener.dismiss();
  stopSpeaking();
  // The click that sends is also the browser's permission to play the answer.
  if (settings.get().aloud) player.unlock();
}
/** Closes the microphone and ends the reading, because the user leaves the chat. */
export function quiet() {
  listener.cancel();
  listener.dismiss();
  stopSpeaking();
}
/** Forgets everything about this conversation. */
export function resetVoice() {
  quiet();
  ready = null;
  reading = null;
  render();
}
/** The final text of a reply, without what is private. @param {string} reply */
function spokenText(reply) {
  const addresses = app.profile?.addresses ?? [];
  return toSpeech(reply, [app.profile?.email ?? "", ...addresses.map((/** @type {any} */ a) => a.line)]);
}
/** Reads a finished reply by itself, if the user wants that for every new one. @param {any} button from `reader` */
export function readAloud(button) {
  const next = readers.get(button);
  if (
    !next ||
    !settings.get().aloud ||
    listener.state.phase !== "idle" ||
    document.hidden ||
    !$("home").hidden ||
    $("page-genie").hidden
  )
    return;
  read(next);
}

// ---------- What is shown ----------

/** Beside the message box. Nothing when this browser cannot listen. */
export const microphone = () =>
  canListen() &&
  h("button", {
    type: "button",
    id: "mic",
    // Its click must not be the first thing the microphone hears.
    "data-quiet": true,
    onclick: pressMicrophone,
  });

const LANGUAGE = { english: "English", hinglish: "Hinglish", hindi: "हिन्दी" };
export const voicePanel = () => h("section", { id: "voice", "aria-label": "Voice", hidden: true });

/** The panel's parts stay, so a button keeps the focus and the words are not read out again and again. @type {{ name: string, words: any } | null} */
let drawn = null;
export function render() {
  const now = state();
  const mic = $("mic");
  const box = $("voice");
  const { interim, hearing, problem } = listener.state;
  if (mic) {
    const on = now === "LISTENING";
    const blocked = permission === "denied";
    mic.disabled = app.busy || !app.options?.genie;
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
  box.classList.toggle("unsure", now === "READY_TO_SEND" && Boolean(ready?.unsure));
  box.hidden = now === "IDLE";
  const name = `${now} ${problem} ${ready?.note} ${permission} ${settings.get().tongue}`;
  if (drawn?.name !== name || !box.childElementCount) {
    const held = box.contains(document.activeElement);
    const button = (/** @type {string} */ text, /** @type {() => void} */ onclick, cls = "") =>
      h("button", { type: "button", class: cls, "data-quiet": true, onclick }, text);
    /** Small, because it stands beside what the user is saying. */
    const cross = (/** @type {string} */ label, /** @type {() => void} */ onclick) =>
      h(
        "button",
        { type: "button", class: "cross", "data-quiet": true, "aria-label": label, title: label, onclick },
        icon("close"),
      );
    const cancel = cross("Cancel", () => listener.cancel());
    const [title, more, ...buttons] = /** @type {[string, string, ...any[]]} */ (
      now === "ASKING"
        ? [
            "Waiting for the microphone",
            permission === "granted" ? "" : "Your browser may ask for permission. Choose Allow.",
            cancel,
          ]
        : now === "LISTENING"
          ? [
              "Listening",
              LANGUAGE[settings.get().tongue],
              cancel,
              button("Done", () => listener.stop(), "primary"),
            ]
          : now === "TRANSCRIBING"
            ? ["Processing", "Writing down what you said.", cancel]
            : now === "READY_TO_SEND"
              ? [
                  ready?.unsure ? "Please check this" : "Transcript ready",
                  ready?.note ?? "",
                  cross("Remove the transcript", takeBack),
                ]
              : now === "ERROR" && problem
                ? [...explain(problem), cross("Close", () => listener.dismiss())]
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
      now === "LISTENING" && wave,
      buttons.length > 0 && h("div", { class: "actions" }, buttons),
    );
    drawn = { name, words };
    if (held) (box.querySelector("button") ?? $("text"))?.focus();
  }
  const heardSoFar = now === "LISTENING" || now === "TRANSCRIBING" ? inOneScript(interim) : "";
  if (drawn.words.textContent !== heardSoFar) {
    drawn.words.textContent = heardSoFar;
    // The newest words of a long sentence stay in view.
    drawn.words.scrollTop = drawn.words.scrollHeight;
  }
}

/** An example in the way the user speaks. @type {Record<import("./speech.js").Tongue, string>} */
const EXAMPLES = {
  english: "What are you craving?",
  hinglish: "Ek masala dosa add kar do",
  hindi: "एक मसाला डोसा ऐड कर दो",
};
/** Shows the chosen language. */
function showTongue() {
  const { tongue } = settings.get();
  for (const b of document.querySelectorAll("[data-tongue]"))
    b.setAttribute("aria-pressed", String(/** @type {HTMLElement} */ (b).dataset.tongue === tongue));
  const box = $("text");
  if (box) box.placeholder = EXAMPLES[canListen() ? tongue : "english"];
}
/** English, Hinglish or Hindi. Nothing when this browser cannot listen. */
function tongues() {
  if (!canListen()) return false;
  const buttons = /** @type {const} */ ([
    ["english", "English"],
    ["hinglish", "Hinglish"],
    ["hindi", "हिन्दी"],
  ]).map(([id, name]) =>
    h(
      "button",
      { type: "button", "data-tongue": id, onclick: () => (settings.set({ tongue: id }), showTongue()) },
      name,
    ),
  );
  queueMicrotask(showTongue);
  return h("div", { class: "tongues", role: "group", "aria-label": "I speak" }, buttons);
}

/** Under the message box, where there is room: how the user speaks. */
export const tongueRow = () => canListen() && h("div", { class: "voice-options" }, tongues());

/** In the sound menu: how the user speaks, whose voice reads, and whether it reads every new reply. */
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
        changed();
      },
    },
    h("span", null, "Read new replies aloud"),
    h("i", { "aria-hidden": "true" }),
  );
  const choice = h("select", {
    "aria-label": "Voice",
    onchange: () => {
      settings.set({ voice: choice.value });
      changed();
    },
  });
  const hint = h("small", { class: "hint", role: "status" });
  /**
   * Plays no sample. If Twiggy's voice did not answer, the browser's would play instead and pass for Twiggy's.
   * The text says which voice comes with the next reply.
   */
  const changed = () => {
    stopSpeaking();
    // This click is also the browser's permission to play that reply.
    if (settings.get().aloud) player.unlock();
    show();
  };
  function show() {
    const now = settings.get();
    showTongue();
    aloud.setAttribute("aria-checked", String(now.aloud));
    const all = speaker.voices();
    const useful = all.filter((v) => /^(en|hi)\b/i.test(v.lang.replace("_", "-")));
    const automatic = pickVoice(all);
    const twiggy = hasTwiggy();
    fill(
      choice,
      h(
        "option",
        { value: "" },
        twiggy ? "Twiggy" : automatic ? `Automatic: ${automatic.name}` : "Automatic",
      ),
      (useful.length ? useful : all).map((v) =>
        h("option", { value: v.voiceURI }, `${v.name} (${v.lang}${v.localService ? "" : ", online"})`),
      ),
    );
    // A voice that is gone falls back to the automatic one, but the choice is kept for when it returns.
    choice.value = all.some((v) => v.voiceURI === now.voice) ? now.voice : "";
    choice.hidden = !(all.length || twiggy);
    const used = pickVoice(all, now.voice);
    hint.textContent =
      twiggy && !choice.value
        ? "Twiggy's own voice. ElevenLabs, an online service, makes it from the reply's text."
        : !used
          ? "This device offers no voice yet, so replies may stay silent."
          : [
              voiceDown && !choice.value && "Twiggy's own voice is not available now.",
              "Your browser's voice.",
              !/^(en|hi).IN$/i.test(used.lang) &&
                "No Indian voice is in use, so Hindi words may sound wrong.",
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
  const label = (/** @type {string} */ text, /** @type {any} */ el) => el && [h("b", null, text), el];
  return h(
    "div",
    { class: "voice-settings" },
    label("I speak", tongues()) ||
      h("small", { class: "hint" }, "This browser cannot turn speech into text. Typing works as always."),
    (speaker.supported || hasTwiggy()) && [aloud, label("Voice for replies", choice), hint],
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
  else if (isSpeaking()) stopSpeaking();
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
