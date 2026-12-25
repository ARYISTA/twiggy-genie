// Speech without any page code: listening, and reading a reply aloud. This file uses only what the browser itself offers.
// ears.js and player.js do the same through the server's speech service.
// A transcript is only text for the message box. Nothing here can send it, and nothing here knows about carts or orders.

// ---------- Listening ----------

/**
 * What the browser's recogniser is asked for. Hinglish is Indian English on purpose: with "en-IN" Chrome writes
 * "Mujhe do masala dosa add kar do", and with "hi-IN" it writes everything in Devanagari. No setting guarantees that
 * mixed sentences are heard correctly.
 */
export const LISTEN_LANGUAGES = /** @type {const} */ ({
  english: "en-IN",
  hinglish: "en-IN",
  hindi: "hi-IN",
});
/** @typedef {keyof typeof LISTEN_LANGUAGES} Tongue */
/** @typedef {"denied" | "no-microphone" | "network" | "nothing-heard" | "interrupted" | "language" | "in-use" | "service" | "quota" | "failed"} ListenProblem */
/** @typedef {{ phase: "idle" | "asking" | "listening" | "transcribing", interim: string, hearing: boolean, problem: ListenProblem | null }} Listening */

/** @type {Record<string, ListenProblem>} */
const PROBLEMS = {
  "not-allowed": "denied",
  "service-not-allowed": "denied",
  "audio-capture": "no-microphone",
  network: "network",
  "no-speech": "nothing-heard",
  aborted: "interrupted",
  "language-not-supported": "language",
};
const MOST_MS = 90_000;
/** A pause this long means that the user has finished. */
const PAUSE_MS = 6000;
/** Some browsers never answer after "stop", or never say that they have ended. */
const ANSWER_MS = 4000;
const UNSURE_BELOW = 0.5;

const tidy = (/** @type {string} */ text) => text.replace(/\s+/g, " ").trim();

/**
 * The whole transcript so far, read again from the start each time, so that a repeated event adds nothing. Android
 * repeats earlier words in later results ("add", "add two", "add two dosas"). Then only the longest one counts.
 * @param {ArrayLike<ArrayLike<{ transcript: string, confidence: number }> & { isFinal: boolean }>} results
 */
export function readResults(results) {
  /** @type {string[]} */
  const parts = [];
  let final = results.length > 0;
  let unsure = false;
  for (const result of Array.from(results)) {
    const best = result[0];
    if (!result.isFinal) final = false;
    // Zero means that the browser does not say.
    else if (best && best.confidence > 0 && best.confidence < UNSURE_BELOW) unsure = true;
    const text = tidy(best?.transcript ?? "");
    if (!text) continue;
    const before = parts.at(-1)?.toLowerCase();
    if (before && `${text.toLowerCase()} `.startsWith(`${before} `)) parts.pop();
    parts.push(text);
  }
  return { text: tidy(parts.join(" ")), final, unsure };
}

/**
 * Listens with the browser's own recogniser until the user presses Done or stops speaking.
 * @param {{
 *   Recognition: (new () => any) | null | undefined,
 *   onChange: (state: Listening) => void,
 *   onText: (text: string, about: { unsure: boolean }) => void,
 * }} options `onText` is called at most once for each `start`.
 */
export function createListener({ Recognition, onChange, onText }) {
  /** @type {Listening} */
  let state = { phase: "idle", interim: "", hearing: false, problem: null };
  /** @type {{ stop: () => void, drop: () => void } | null} */
  let session = null;
  const change = (/** @type {Partial<Listening>} */ next) => onChange((state = { ...state, ...next }));

  return {
    supported: Boolean(Recognition),
    get state() {
      return state;
    },
    /** Call this only from a click or key press. Does nothing while it is already listening. @param {string} lang */
    start(lang) {
      if (!Recognition || session) return false;
      /** Some browsers end after each pause and are then started again. These are the words from before that. */
      let earlier = "";
      let unsure = false;
      let heard = { text: "", final: false, unsure: false };
      /** @type {ListenProblem | null} */
      let problem = null;
      /** @type {any} */
      let recognition = null;
      let stopping = false;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let most;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let pause;
      const all = () => tidy(`${earlier} ${heard.text}`);
      /** Every end comes through here once. Later events of this session are ignored. @param {boolean} keep */
      const finish = (keep) => {
        if (session !== mine) return;
        session = null;
        clearTimeout(most);
        clearTimeout(pause);
        const text = keep ? all() : "";
        change({
          phase: "idle",
          interim: "",
          hearing: false,
          problem: !keep || text ? null : (problem ?? "nothing-heard"),
        });
        // Words that the browser never called final are kept, but marked.
        if (text) onText(text, { unsure: unsure || heard.unsure || (Boolean(heard.text) && !heard.final) });
      };
      const abort = () => {
        try {
          recognition?.abort();
        } catch {
          // It had ended already.
        }
      };
      const quiet = () => {
        clearTimeout(pause);
        pause = setTimeout(mine.stop, PAUSE_MS);
      };
      const mine = {
        stop() {
          if (stopping) return;
          stopping = true;
          clearTimeout(pause);
          clearTimeout(most);
          // The words are on their way, but some browsers never send them.
          most = setTimeout(() => (finish(true), abort()), ANSWER_MS);
          change({ phase: "transcribing", hearing: false });
          try {
            recognition.stop();
          } catch {
            finish(true);
          }
        },
        drop() {
          finish(false);
          abort();
        },
      };
      const listen = () => {
        const own = (recognition = new Recognition());
        own.lang = lang;
        own.continuous = true;
        own.interimResults = true;
        own.maxAlternatives = 1;
        const on = (/** @type {string} */ event, /** @type {(e: any) => void} */ work) =>
          (own[`on${event}`] = (/** @type {any} */ e) => session === mine && recognition === own && work(e));
        on("start", () => {
          if (state.phase !== "asking") return;
          change({ phase: "listening" });
          most = setTimeout(mine.stop, MOST_MS);
        });
        on("speechstart", () => state.phase === "listening" && change({ hearing: true }));
        on("speechend", () => {
          if (state.phase !== "listening") return;
          change({ hearing: false });
          quiet();
        });
        on("result", (e) => {
          heard = readResults(e.results);
          change({ interim: all() });
          if (!stopping) quiet();
        });
        on("error", (e) => (problem = PROBLEMS[e.error] ?? "failed"));
        on("end", () => {
          if (stopping || problem || !heard.text) return finish(true);
          // Only a pause. What was said stays, and listening goes on.
          earlier = all();
          unsure ||= heard.unsure || !heard.final;
          heard = { text: "", final: false, unsure: false };
          try {
            listen();
          } catch {
            finish(true);
          }
        });
        own.start();
      };
      session = mine;
      change({ phase: "asking", interim: "", hearing: false, problem: null });
      try {
        listen();
      } catch {
        problem = "failed";
        finish(true);
      }
      return true;
    },
    /** The user has finished speaking. */
    stop: () => session?.stop(),
    /** Throws away what was heard and closes the microphone. */
    cancel: () => session?.drop(),
    dismiss: () => state.problem && change({ problem: null }),
  };
}

// ---------- Reading aloud ----------

/** What a text about the user says instead. */
const ON_SCREEN = "That part is on your screen.";
/** Sentences about the user's own profile are not for everyone in the room. */
const PRIVATE =
  /\b(your|you are|you re|you have|aap|aapka|aapki)\b.*\b(profile|e-?mail|phone|address|allerg\w*|diet|jain|vegetarian|eggetarian|budget)\b|\S+@\S+\.\w+/iu;
/** The same in Devanagari, where \b does not work. */
const PRIVATE_HINDI = /आप.*(?:प्रोफ|एलर्जी|बजट|डाइट|पता|पते|ईमेल|फ़ोन|फोन)/u;

/**
 * A reply as it should sound: no markup, ids, links or pictures, "₹300" as "300 rupees", and nothing from the profile.
 * The words stay as they are; nothing is translated.
 * @param {string} reply @param {string[]} [secrets] texts that are never spoken, such as address lines
 */
export function toSpeech(reply, secrets = []) {
  let text = reply.normalize("NFC").replace(/\r/g, "");
  // The place in a preview. It comes first, because an address may hold a full stop.
  text = text.replace(
    /Deliver to: .*?(?=\s*About \d+ minutes|\n|$)/g,
    "The delivery address is on your screen.",
  );
  for (const secret of secrets.map((s) => s.trim()).filter((s) => s.length > 2))
    text = text.replaceAll(secret, " ");
  const lines = text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b[\da-f]{8}-[\da-f-]{27}\b/gi, " ")
    .replace(/\b[DR]\d{3,4}\b/g, " ")
    .replace(/\(\s*\)/g, " ")
    .split("\n")
    .filter((line) => !/^[\s|:-]+$/.test(line))
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]|#+)\s+/, "")
        .replace(/[*_`]+/g, "")
        .replace(/^\s*\||\|\s*$/g, "")
        .replace(/\s*\|\s*/g, ", ")
        .replace(/₹\s?([\d,]*\d(?:\.\d+)?)/g, "$1 rupees")
        .replace(/(\d)\s*×\s*/g, "$1 ")
        .replace(/\p{Extended_Pictographic}|\u200d|\ufe0f|[<>]/gu, " ")
        .replace(/\s+([.,;:!?])/g, "$1"),
    )
    .map(tidy)
    .filter(Boolean)
    .map((line) => (/[.!?…।:,;]$/.test(line) ? line : `${line}.`));
  /** @type {string[]} */
  const said = [];
  for (const sentence of sentences(lines.join(" "))) {
    const next = PRIVATE.test(sentence) || PRIVATE_HINDI.test(sentence) ? ON_SCREEN : sentence;
    if (next !== ON_SCREEN || said.at(-1) !== ON_SCREEN) said.push(next);
  }
  return said.join(" ");
}
const sentences = (/** @type {string} */ text) => text.split(/(?<=[.!?…।])\s+/).filter(Boolean);

/** Pieces of a few sentences. Chrome goes silent in the middle of long ones. @param {string} text @param {number} [most] */
export function pieces(text, most = 180) {
  /** @type {string[]} */
  const out = [];
  for (const sentence of sentences(text)) {
    let rest = sentence;
    while (rest.length > most) {
      const space = rest.lastIndexOf(" ", most);
      const at = space > 0 ? space : most;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).trim();
    }
    const last = out.at(-1);
    if (last && last.length + rest.length < most) out[out.length - 1] = `${last} ${rest}`;
    else if (rest) out.push(rest);
  }
  return out;
}

/** @typedef {{ name: string, lang: string, voiceURI: string, localService: boolean, default?: boolean }} Voice */
const langOf = (/** @type {Voice} */ v) => v.lang.replace("_", "-").toLowerCase();
/**
 * The user's choice if it is still there. Otherwise Indian English, then other English. A voice on the device comes
 * before one that sends the text to a server. Text in Devanagari needs a Hindi voice.
 * @template {Voice} V @param {V[]} voices @param {string} [chosen] @param {string} [text] @returns {V | null}
 */
export function pickVoice(voices, chosen = "", text = "") {
  const hindi = (text.match(/\p{Script=Devanagari}/gu)?.length ?? 0) > text.length / 3;
  const rank = (/** @type {V} */ v) => {
    const lang = langOf(v);
    const place = hindi && lang.startsWith("hi") ? 0 : lang === "en-in" ? 1 : lang.startsWith("en") ? 2 : 3;
    return place * 4 + (v.localService ? 0 : 2) + (v.default ? 0 : 1);
  };
  const wanted = voices.find((v) => v.voiceURI === chosen);
  if (wanted && !(hindi && voices.some((v) => langOf(v).startsWith("hi")))) return wanted;
  return [...voices].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

const KEY = "twiggy.voice";
/** `explained` and `explainedService`: the user has read where the sound goes. @type {{ aloud: boolean, voice: string, tongue: Tongue, explained: boolean, explainedService: boolean }} */
const START = { aloud: false, voice: "", tongue: "english", explained: false, explainedService: false };
/** Choices about voice, kept on this device. @param {() => Pick<Storage, "getItem" | "setItem">} storage */
export function createVoiceSettings(storage) {
  const read = () => {
    try {
      const saved = JSON.parse(storage().getItem(KEY) ?? "{}");
      return {
        aloud: saved.aloud === true,
        voice: typeof saved.voice === "string" ? saved.voice : START.voice,
        tongue: /** @type {Tongue} */ (
          Object.hasOwn(LISTEN_LANGUAGES, saved.tongue) ? saved.tongue : START.tongue
        ),
        explained: saved.explained === true,
        explainedService: saved.explainedService === true,
      };
    } catch {
      return { ...START };
    }
  };
  let now = read();
  return {
    get: () => ({ ...now }),
    set(/** @type {Partial<typeof START>} */ change) {
      now = { ...now, ...change };
      try {
        storage().setItem(KEY, JSON.stringify(now));
      } catch {
        // Storage can be full or blocked. The choice then holds for this page.
      }
    },
  };
}

/** If nothing is heard after this long, the voice does not work. */
const SILENT_MS = 6000;
/**
 * Reads one text at a time.
 * @param {{
 *   synth: Pick<SpeechSynthesis, "speak" | "cancel" | "getVoices"> | null | undefined,
 *   Utterance: (new (text: string) => any) | null | undefined,
 *   onChange: (state: { speaking: boolean, failed: boolean }) => void,
 *   onPhase?: () => void,
 * }} options `onPhase` tells that the first word was heard, or that it was paused or goes on.
 */
export function createSpeaker({ synth, Utterance, onChange, onPhase = () => {} }) {
  /** @type {{ phase: "loading" | "playing" | "paused", read: () => void } | null} */
  let current = null;
  /** The reply that was read last. @type {unknown} */
  let last;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const voices = () => /** @type {SpeechSynthesisVoice[]} */ (synth?.getVoices() ?? []);
  const end = (failed = false) => {
    if (!current) return;
    current = null;
    clearTimeout(timer);
    try {
      synth?.cancel();
    } catch {
      // Nothing was playing.
    }
    onChange({ speaking: false, failed });
  };
  return {
    supported: Boolean(synth && Utterance),
    voices,
    get speaking() {
      return current !== null;
    },
    /** @returns {"idle" | "loading" | "playing" | "paused"} */
    get phase() {
      return current?.phase ?? "idle";
    },
    /** The browser's own pause ends the reading on Android, so this one stops, and goes on with the same sentence. */
    pause() {
      if (current?.phase !== "playing") return;
      current.phase = "paused";
      clearTimeout(timer);
      synth?.cancel();
      onPhase();
    },
    resume() {
      if (current?.phase !== "paused") return;
      current.phase = "loading";
      current.read();
      onPhase();
    },
    /** @param {string} text @param {{ key: unknown, voice?: string }} about The same `key` is read only once. */
    speak(text, { key, voice: chosen = "" }) {
      const parts = pieces(text);
      if (!synth || !Utterance || key === last || !parts.length) return false;
      last = key;
      end();
      const voice = pickVoice(voices(), chosen, text);
      let at = 0;
      const mine = {
        phase: /** @type {"loading" | "playing" | "paused"} */ ("loading"),
        /** The browser drops utterances that nobody holds, and with them their events. @type {any[]} */
        utterances: [],
        read() {
          const first = at;
          const turn = (mine.utterances = parts.slice(first).map((part, i) => {
            const u = new Utterance(part);
            u.lang = voice?.lang ?? "en-IN";
            if (voice) u.voice = voice;
            u.onstart = () => {
              if (!live(turn)) return;
              at = first + i;
              clearTimeout(timer);
              if (mine.phase === "playing") return;
              mine.phase = "playing";
              onPhase();
            };
            u.onend = () => live(turn) && first + i === parts.length - 1 && end();
            u.onerror = () => live(turn) && end(true);
            return u;
          }));
          timer = setTimeout(() => live(turn) && end(true), SILENT_MS);
          try {
            // Also ends what another tab or an earlier page left in the queue.
            synth.cancel();
            turn.forEach((u) => synth.speak(u));
          } catch {
            end(true);
          }
        },
      };
      /** After a pause, the browser still reports the end of what was cut off. @param {any[]} turn */
      const live = (turn) => current === mine && mine.phase !== "paused" && mine.utterances === turn;
      current = mine;
      onChange({ speaking: true, failed: false });
      mine.read();
      return true;
    },
    stop: () => end(),
  };
}
