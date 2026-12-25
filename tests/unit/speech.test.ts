import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createListener,
  createSpeaker,
  createVoiceSettings,
  LISTEN_LANGUAGES,
  type Listening,
  pickVoice,
  pieces,
  readResults,
  toSpeech,
  type Voice,
} from "../../apps/web/public/speech.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Piece = [text: string, final?: boolean, confidence?: number];
const results = (...list: Piece[]) =>
  list.map(([transcript, isFinal = false, confidence = 0]) =>
    Object.assign([{ transcript, confidence }], { isFinal }),
  );

/** A browser that can listen. Tests decide what it hears. */
function ears({ broken = false, abortEnds = true } = {}) {
  const made: Recogniser[] = [];
  class Recogniser {
    [handler: `on${string}`]: ((e: unknown) => void) | undefined;
    lang = "";
    continuous = true;
    interimResults = false;
    calls: string[] = [];
    constructor() {
      made.push(this);
    }
    start() {
      this.calls.push("start");
      if (broken) throw new Error("InvalidStateError");
    }
    stop() {
      this.calls.push("stop");
    }
    abort() {
      this.calls.push("abort");
      if (!abortEnds) return;
      this.fire("error", { error: "aborted" });
      this.fire("end");
    }
    fire(event: string, detail: object = {}) {
      this[`on${event}`]?.(detail);
    }
    hears(...list: Piece[]) {
      this.fire("result", { results: results(...list) });
    }
  }
  const texts: [string, boolean][] = [];
  const phases: string[] = [];
  const listener = createListener({
    Recognition: Recogniser,
    onChange: (s: Listening) => {
      if (phases.at(-1) !== s.phase) phases.push(s.phase);
    },
    onText: (text, { unsure }) => texts.push([text, unsure]),
  });
  return { listener, made, texts, phases };
}
/** Listening has begun. */
function open(lang: string = LISTEN_LANGUAGES.english) {
  const e = ears();
  e.listener.start(lang);
  const mic = e.made[0]!;
  mic.fire("start");
  return { ...e, mic };
}

describe("listening", () => {
  it("does nothing in a browser without speech recognition", () => {
    const onChange = vi.fn();
    const listener = createListener({ Recognition: undefined, onChange, onText: onChange });
    expect([listener.supported, listener.start("en-IN")]).toEqual([false, false]);
    listener.stop();
    listener.cancel();
    expect(onChange).not.toHaveBeenCalled();
  });
  it("does not touch the microphone before it is asked to", () => {
    const { listener, made } = ears();
    expect(listener.supported).toBe(true);
    expect(made).toEqual([]);
  });
  it("shows words while they come, and gives the final text once", () => {
    const { listener, mic, texts, phases } = open();
    expect(mic).toMatchObject({ lang: "en-IN", continuous: true, interimResults: true });
    mic.fire("speechstart");
    expect(listener.state.hearing).toBe(true);
    // As Chrome sends them: a sure part and an unsure part.
    mic.hears(["add"], [" two masala dosa"]);
    expect(listener.state.interim).toBe("add two masala dosa");
    expect(texts).toEqual([]);
    mic.fire("speechend");
    mic.hears(["add two masala dosa to my cart", true]);
    expect(texts).toEqual([]);
    listener.stop();
    mic.fire("end");
    expect(texts).toEqual([["add two masala dosa to my cart", false]]);
    expect(phases).toEqual(["asking", "listening", "transcribing", "idle"]);
    expect(listener.state).toEqual({ phase: "idle", interim: "", hearing: false, problem: null });
  });
  it("keeps Hinglish as the browser wrote it", () => {
    const { listener, mic, texts } = open(LISTEN_LANGUAGES.hinglish);
    mic.hears(["Mujhe Do masala dosa cart mein add kar do", true]);
    listener.stop();
    mic.fire("end");
    expect(texts).toEqual([["Mujhe Do masala dosa cart mein add kar do", false]]);
  });
  it("ignores repeated and late events", () => {
    const { listener, mic, texts } = open();
    for (let i = 0; i < 3; i++) mic.hears(["add a lassi", true]);
    listener.stop();
    mic.fire("end");
    mic.fire("end");
    mic.hears(["add a lassi", true]);
    mic.fire("end");
    expect(texts).toEqual([["add a lassi", false]]);
  });
  it.each<[string, ReturnType<typeof results>, string]>([
    [
      "Android's growing results",
      results(["add", true], ["add two", true], ["add two dosas", true]),
      "add two dosas",
    ],
    ["the same result twice", results(["Yes", true], ["yes", true]), "yes"],
    ["separate parts", results(["add a dosa", true], [" and a lassi", true]), "add a dosa and a lassi"],
    ["a part of a word", results(["add", true], ["address", true]), "add address"],
    ["empty parts", results([" "], ["dosa", true]), "dosa"],
    ["nothing", results(), ""],
  ])("reads %s", (_, list, text) => expect(readResults(list).text).toBe(text));
  it("marks what the browser was not sure of", () => {
    expect(readResults(results(["yes", true, 0.3])).unsure).toBe(true);
    expect(readResults(results(["yes", true, 0.9])).unsure).toBe(false);
    // Words that never became final.
    const { mic, texts } = open();
    mic.hears(["mere cart mein"]);
    mic.fire("error", { error: "network" });
    mic.fire("end");
    expect(texts).toEqual([["mere cart mein", true]]);
  });
  it.each([
    ["not-allowed", "denied"],
    ["service-not-allowed", "denied"],
    ["audio-capture", "no-microphone"],
    ["network", "network"],
    ["no-speech", "nothing-heard"],
    ["aborted", "interrupted"],
    ["language-not-supported", "language"],
    ["something-new", "failed"],
  ])("explains %s as %s, and can start again", (error, problem) => {
    const { listener, made, texts } = ears();
    listener.start("en-IN");
    made[0]!.fire("error", { error });
    made[0]!.fire("end");
    expect(listener.state).toMatchObject({ phase: "idle", problem });
    expect(texts).toEqual([]);
    expect(listener.start("en-IN")).toBe(true);
    expect(listener.state.problem).toBeNull();
  });
  it("says so when it ends without words, as Chrome does after a very short sound", () => {
    const { listener, mic, texts } = open();
    mic.fire("speechstart");
    mic.fire("speechend");
    mic.hears(["  ", true]);
    mic.fire("end");
    expect(listener.state.problem).toBe("nothing-heard");
    expect(texts).toEqual([]);
  });
  it("has one session, however often it is started", () => {
    const { listener, made } = ears();
    expect([1, 2, 3].map(() => listener.start("en-IN"))).toEqual([true, false, false]);
    made[0]!.fire("start");
    expect(listener.start("en-IN")).toBe(false);
    expect(made).toHaveLength(1);
  });
  it("waits for the last words after stop, but not for ever", () => {
    const { listener, mic, texts } = open();
    mic.hears(["one paneer"]);
    listener.stop();
    expect(listener.state.phase).toBe("transcribing");
    mic.hears(["one paneer biryani", true]);
    mic.fire("end");
    const silent = open();
    silent.mic.hears(["one lassi"]);
    silent.listener.stop();
    vi.advanceTimersByTime(4000);
    expect(silent.mic.calls).toEqual(["start", "stop", "abort"]);
    expect([texts, silent.texts]).toEqual([[["one paneer biryani", false]], [["one lassi", true]]]);
  });
  it("ends by itself when the browser never says that it has ended", () => {
    const { listener, mic } = open();
    mic.fire("speechend");
    vi.advanceTimersByTime(10_000);
    expect([listener.state.phase, mic.calls.at(-1)]).toEqual(["idle", "abort"]);
  });
  it("never listens longer than 90 seconds", () => {
    const { mic } = open();
    vi.advanceTimersByTime(90_000);
    expect(mic.calls).toEqual(["start", "stop"]);
  });
  it("goes on after a pause and keeps what was said before it", () => {
    const { listener, made, texts, mic } = open();
    mic.hears(["mujhe do dosa chahiye", true]);
    // Safari and Android end after each pause.
    mic.fire("end");
    expect([made.length, listener.state.phase]).toEqual([2, "listening"]);
    made[1]!.fire("start");
    made[1]!.hears(["and one lassi", true]);
    expect(listener.state.interim).toBe("mujhe do dosa chahiye and one lassi");
    // Late events of the first one count no more.
    mic.hears(["something else", true]);
    listener.stop();
    made[1]!.fire("end");
    expect(texts).toEqual([["mujhe do dosa chahiye and one lassi", false]]);
    expect(made).toHaveLength(2);
  });
  it("stops by itself after a long pause, but not after a short one", () => {
    const { listener, mic } = open();
    mic.hears(["one dosa", true]);
    vi.advanceTimersByTime(5000);
    mic.hears(["one dosa", true], [" and one idli", true]);
    vi.advanceTimersByTime(5000);
    expect(listener.state.phase).toBe("listening");
    vi.advanceTimersByTime(1000);
    expect(listener.state.phase).toBe("transcribing");
  });
  it("throws everything away on cancel, also when the user leaves the page", () => {
    const { listener, mic, texts } = open();
    mic.hears(["yes", true]);
    listener.cancel();
    expect(mic.calls).toEqual(["start", "abort"]);
    mic.hears(["yes", true]);
    mic.fire("end");
    expect(texts).toEqual([]);
    expect(listener.state).toMatchObject({ phase: "idle", problem: null });
  });
  it("does not mix a cancelled session with the next one", () => {
    const { listener, made, texts } = ears({ abortEnds: false });
    listener.start("en-IN");
    listener.cancel();
    listener.start("en-IN");
    made[0]!.hears(["old", true]);
    made[0]!.fire("end");
    expect(listener.state.phase).toBe("asking");
    made[1]!.fire("start");
    made[1]!.hears(["new", true]);
    listener.stop();
    made[1]!.fire("end");
    expect(texts).toEqual([["new", false]]);
  });
  it("survives a browser that refuses to start", () => {
    const { listener } = ears({ broken: true });
    listener.start("en-IN");
    expect(listener.state).toMatchObject({ phase: "idle", problem: "failed" });
  });
});

const voice = (name: string, lang: string, more: Partial<Voice> = {}): Voice => ({
  ...{ name, lang, voiceURI: name, localService: true },
  ...more,
});
const HEERA = voice("Heera", "en-IN");
const ZIRA = voice("Zira", "en-US", { default: true });
const SWARA = voice("Swara", "hi_IN", { localService: false });

/** A browser that can speak. */
function mouth(voices: Voice[] = [ZIRA, HEERA]) {
  class Utterance {
    lang = "";
    voice: Voice | null = null;
    onstart?: () => void;
    onend?: () => void;
    onerror?: () => void;
    text: string;
    constructor(text: string) {
      this.text = text;
    }
  }
  const queue: Utterance[] = [];
  const synth = {
    getVoices: () => voices as never,
    speak: vi.fn((u: Utterance) => void queue.push(u)),
    cancel: vi.fn(() => {
      // Chrome reports the interruption to every utterance.
      for (const u of queue.splice(0)) u.onerror?.();
    }),
  };
  const states: string[] = [];
  const speaker = createSpeaker({
    synth: synth as never,
    Utterance: Utterance,
    onChange: ({ speaking, failed }) => states.push(failed ? "failed" : speaking ? "speaking" : "quiet"),
  });
  const finish = () => {
    while (queue[0]) {
      const u = queue.shift()!;
      u.onstart?.();
      u.onend?.();
    }
  };
  return { speaker, synth, queue, states, finish };
}

describe("voice settings", () => {
  const storage = (start: Record<string, string> = {}) => {
    const saved = new Map(Object.entries(start));
    return () => ({
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
    });
  };
  it("are off, in English and not yet explained at first", () => {
    expect(createVoiceSettings(storage()).get()).toEqual({
      aloud: false,
      voice: "",
      tongue: "english",
      explained: false,
      explainedService: false,
    });
  });
  it("are kept, and change only when the user changes them", () => {
    const place = storage();
    createVoiceSettings(place).set({ aloud: true, tongue: "hinglish", voice: "Heera" });
    expect(createVoiceSettings(place).get()).toMatchObject({
      aloud: true,
      tongue: "hinglish",
      voice: "Heera",
    });
    createVoiceSettings(place).set({ aloud: false });
    expect(createVoiceSettings(place).get()).toMatchObject({ aloud: false, tongue: "hinglish" });
  });
  it("survive broken and blocked storage", () => {
    for (const text of ["{", "[]", '{"aloud":"yes","tongue":"toString","voice":5}'])
      expect(createVoiceSettings(storage({ "twiggy.voice": text })).get()).toMatchObject({
        aloud: false,
        tongue: "english",
        voice: "",
      });
    const blocked = createVoiceSettings(() => {
      throw new Error("SecurityError");
    });
    blocked.set({ aloud: true });
    expect(blocked.get().aloud).toBe(true);
  });
});

describe("choosing a voice", () => {
  it("takes the user's choice, then Indian English, then other English, then anything", () => {
    const french = voice("Amelie", "fr-FR", { default: true });
    const online = voice("Google India", "en-IN", { localService: false });
    expect(pickVoice([ZIRA, HEERA], "Zira")).toBe(ZIRA);
    expect(pickVoice([french, ZIRA, online, HEERA])).toBe(HEERA);
    expect(pickVoice([french, ZIRA, online])).toBe(online);
    expect(pickVoice([french, ZIRA])).toBe(ZIRA);
    expect(pickVoice([french])).toBe(french);
    expect(pickVoice([], "Heera")).toBeNull();
    expect(pickVoice([ZIRA, HEERA], "a voice that is gone")).toBe(HEERA);
  });
  it("reads Devanagari with a Hindi voice, and Hinglish in Latin letters with an Indian one", () => {
    const all = [ZIRA, HEERA, SWARA];
    expect(pickVoice(all, "Zira", "आपका डोसा तैयार है")).toBe(SWARA);
    expect(pickVoice(all, "", "Aapka dosa cart mein hai")).toBe(HEERA);
    expect(pickVoice([ZIRA], "", "आपका डोसा तैयार है")).toBe(ZIRA);
  });
});

describe("what is said", () => {
  it("is the reply without markup, ids, links or pictures", () => {
    expect(
      toSpeech(
        "Here you go 🎉\n\n- **Mysore Masala Dosa** – ₹343, 31 min (D0001)\n- 2 × Lassi: ₹1,180\n\n| Dish | Allergens |\n|---|---|\n| Rava Upma | gluten |\n\nSee https://example.com/x",
      ),
    ).toBe(
      "Here you go. Mysore Masala Dosa – 343 rupees, 31 min. 2 Lassi: 1,180 rupees. Dish, Allergens. Rava Upma, gluten. See.",
    );
  });
  it("keeps Hinglish as it is written", () =>
    expect(toSpeech("Aapka **masala dosa** cart mein hai. Order kar doon?")).toBe(
      "Aapka masala dosa cart mein hai. Order kar doon?",
    ));
  it("never holds the address, not even one with full stops", () => {
    const preview =
      "**Chaat Hub 1**\n- 1 × Mysore Masala Dosa: ₹343\n**Total: ₹343**\nDeliver to: Home, 12 St. Mark's Rd., Bengaluru. About 31 minutes (simulated).\n\nShall I place this order? Reply **yes** to confirm.";
    const said = toSpeech(preview, ["12 St. Mark's Rd."]);
    expect(said).toBe(
      "Chaat Hub 1. 1 Mysore Masala Dosa: 343 rupees. Total: 343 rupees. The delivery address is on your screen. About 31 minutes (simulated). Shall I place this order? Reply yes to confirm.",
    );
    expect(toSpeech("It goes to 5 Lake Road today.", ["5 Lake Road", ""])).toBe("It goes to today.");
  });
  it("points to the screen for sentences about the user's profile", () => {
    expect(
      toSpeech(
        "I left out Lemon Rice. Your allergies include peanut. You are vegetarian. Mail a.b@example.com now. Would you like a dosa?",
      ),
    ).toBe("I left out Lemon Rice. That part is on your screen. Would you like a dosa?");
    for (const text of [
      "The total is ₹686, which is ₹186 over the ₹500 budget in your profile.",
      "Until then I keep to your jain diet.",
    ])
      expect(toSpeech(text)).toBe("That part is on your screen.");
  });
  it("is cut into short pieces without losing a word", () => {
    const long = Array.from({ length: 60 }, (_, i) => `Dish number ${i} costs ${i} rupees.`).join(" ");
    const parts = pieces(`${long} ${"word ".repeat(100)}`);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(180);
    expect(parts.join(" ")).toBe(`${long} ${"word ".repeat(100)}`.trim());
    expect(pieces("")).toEqual([]);
    expect(pieces("x".repeat(400)).join("")).toBe("x".repeat(400));
  });
});

describe("speaking", () => {
  it("does nothing without support", () => {
    const speaker = createSpeaker({ synth: undefined, Utterance: undefined, onChange: vi.fn() });
    expect([speaker.supported, speaker.speak("Hi.", { key: 1 }), speaker.voices()]).toEqual([
      false,
      false,
      [],
    ]);
    speaker.stop();
  });
  it("reads a long reply to its end and then is quiet", () => {
    const { speaker, queue, states, finish } = mouth();
    expect(speaker.speak("A sentence about food. ".repeat(40), { key: 1 })).toBe(true);
    expect(queue.length).toBeGreaterThan(3);
    expect(queue[0]).toMatchObject({ voice: HEERA, lang: "en-IN" });
    expect(speaker.speaking).toBe(true);
    finish();
    expect([speaker.speaking, states]).toEqual([false, ["speaking", "quiet"]]);
  });
  it("reads the same reply only once", () => {
    const { speaker, synth, finish } = mouth();
    const reply = {};
    speaker.speak("Hello.", { key: reply });
    expect(speaker.speak("Hello.", { key: reply })).toBe(false);
    finish();
    expect(speaker.speak("Hello.", { key: reply })).toBe(false);
    expect(speaker.speak("Hello.", { key: {} })).toBe(true);
    expect(synth.speak).toHaveBeenCalledTimes(2);
  });
  it("stops at once, and says nothing about a failure", () => {
    const { speaker, synth, queue, states } = mouth();
    speaker.speak("One. Two.", { key: 1 });
    synth.cancel.mockClear();
    speaker.stop();
    expect(synth.cancel).toHaveBeenCalledOnce();
    expect([queue, states]).toEqual([[], ["speaking", "quiet"]]);
    speaker.stop();
    expect(states).toHaveLength(2);
  });
  it("ends the old reply before it begins the new one", () => {
    const { speaker, queue, states, finish } = mouth();
    speaker.speak("Old.", { key: 1 });
    speaker.speak("New.", { key: 2 });
    expect(queue.map((u) => u.text)).toEqual(["New."]);
    finish();
    expect(states).toEqual(["speaking", "quiet", "speaking", "quiet"]);
  });
  it("pauses, and goes on with the same sentence group", () => {
    const { speaker, queue, states, finish } = mouth();
    speaker.speak("A sentence about food. ".repeat(40), { key: 1 });
    expect(speaker.phase).toBe("loading");
    const all = queue.map((u) => u.text);
    queue.shift()!.onstart!();
    expect(speaker.phase).toBe("playing");
    queue[0]!.onstart!();
    speaker.pause();
    vi.advanceTimersByTime(60_000);
    expect([speaker.phase, speaker.speaking, queue.length]).toEqual(["paused", true, 0]);
    speaker.resume();
    expect(queue.map((u) => u.text)).toEqual(all.slice(1));
    finish();
    expect([speaker.phase, states]).toEqual(["idle", ["speaking", "quiet"]]);
  });
  it("still tries without any voice, and gives up when nothing is heard", () => {
    const { speaker, queue, states } = mouth([]);
    speaker.speak("Hello.", { key: 1 });
    expect(queue[0]).toMatchObject({ voice: null, lang: "en-IN" });
    vi.advanceTimersByTime(6000);
    expect(states).toEqual(["speaking", "failed"]);
  });
});
