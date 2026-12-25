import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLiveListener,
  createResampler,
  createTranscript,
  createVoiceDetector,
  joined,
  LISTEN_RATE,
} from "../../apps/web/public/ears.js";
import { createPlayer, createSampler } from "../../apps/web/public/player.js";

const RATE = 48_000;
const sound = (ms: number, loud = 0.2) =>
  Float32Array.from({ length: (RATE * ms) / 1000 }, (_, i) => loud * Math.sin(i / 20));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("sound for the service", () => {
  it.each([48_000, 44_100, 16_000])("turns %i samples a second into 16,000", (rate) => {
    const resample = createResampler(rate);
    let count = 0;
    // In the pieces in which a browser sends them.
    for (let i = 0; i < rate; i += 1024) {
      const out = resample(new Float32Array(Math.min(1024, rate - i)).fill(0.5));
      count += out.length;
      for (const s of out) expect(Math.abs(s - 16_384)).toBeLessThan(3);
    }
    expect(Math.abs(count - LISTEN_RATE)).toBeLessThanOrEqual(1);
  });
  it("cuts off what is too loud, and joins pieces in order", () => {
    expect([...createResampler(16_000)(Float32Array.of(2, -2, 0))]).toEqual([32_767, -32_768, 0]);
    expect([...joined([Int16Array.of(1, 2), Int16Array.of(), Int16Array.of(3)])]).toEqual([1, 2, 3]);
  });
  it("puts played samples together when a piece ends in the middle of one", () => {
    const samples = createSampler();
    const got = [
      ...samples(Uint8Array.of(0, 64, 0)),
      ...samples(Uint8Array.of(192)),
      ...samples(Uint8Array.of(0, 0)),
    ];
    expect(got).toEqual([0.5, -0.5, 0]);
  });
});

it("tells a soft voice from a noisy room", () => {
  const hears = (loud: number, before = 0) => {
    const isVoice = createVoiceDetector();
    for (let i = 0; i < 200; i++) isVoice(sound(20, before));
    return isVoice(sound(20, loud));
  };
  expect([hears(0.01), hears(0.2), hears(0.2, 0.01)]).toEqual([true, true, true]);
  expect([hears(0), hears(0.004), hears(0.01, 0.01)]).toEqual([false, false, false]);
});

it("collects segments, replaces the open end and drops a repeated event", () => {
  const t = createTranscript();
  t.partial("mujhe do");
  t.partial("mujhe do dosa");
  expect([t.text, t.waiting]).toEqual(["mujhe do dosa", true]);
  t.commit("मुझे दो डोसा चाहिए.");
  t.commit("मुझे दो डोसा चाहिए.");
  t.partial("and make it");
  expect(t.text).toBe("मुझे दो डोसा चाहिए. and make it");
  t.commit("and make it spicy.");
  // The user really says it twice.
  t.partial("and make it spicy.");
  t.commit("and make it spicy.");
  expect([t.text, t.waiting]).toEqual(["मुझे दो डोसा चाहिए. and make it spicy. and make it spicy.", false]);
});

/** A page with a microphone and a speech service. Tests decide what happens on both. */
function room({
  mic = null as null | { name: string },
  ticket = null as object | null,
  recorded = null as object | string | null,
} = {}) {
  type Sent = { message_type: string; audio_base_64: string; commit: boolean; sample_rate: number };
  class Socket {
    sent: Sent[] = [];
    closed = false;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    url: string;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    send(text: string) {
      this.sent.push(JSON.parse(text) as Sent);
    }
    close() {
      this.closed = true;
    }
    says(message_type: string, text?: string) {
      this.onmessage?.({ data: JSON.stringify({ message_type, text }) });
    }
  }
  const sockets: Socket[] = [];
  const texts: [string, boolean][] = [];
  const phases: string[] = [];
  const down: string[] = [];
  let micOpen = 0;
  let hear: (sound: Float32Array, rate: number) => void = () => {};
  let lose = () => {};
  const transcribe = vi.fn<(audio: Uint8Array, tongue: string) => Promise<string>>(() =>
    typeof recorded === "string"
      ? Promise.resolve(recorded)
      : Promise.reject(Object.assign(new Error("x"), recorded ?? { details: { reason: "down" } })),
  );
  const askTicket = vi.fn(() =>
    ticket ? Promise.reject(Object.assign(new Error("x"), ticket)) : Promise.resolve({ url: "wss://x" }),
  );
  const listener = createLiveListener({
    supported: () => true,
    microphone: ({ onSound, onLost }) => {
      if (mic) return Promise.reject(Object.assign(new Error("x"), mic));
      micOpen++;
      hear = onSound;
      lose = onLost;
      return Promise.resolve({ close: () => void micOpen-- });
    },
    ticket: askTicket,
    transcribe,
    Socket,
    now: () => Date.now(),
    onChange: (s) => phases.at(-1) !== s.phase && phases.push(s.phase),
    onText: (text, { unsure }) => texts.push([text, unsure]),
    onDown: (reason) => down.push(reason),
  });
  const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  return {
    listener,
    sockets,
    texts,
    phases,
    down,
    transcribe,
    askTicket,
    wait,
    lose: () => lose(),
    get micOpen() {
      return micOpen;
    },
    /** Speaks for this long. */
    async speak(ms: number, loud = 0.2) {
      for (let done = 0; done < ms; done += 100) {
        hear(sound(100, loud), RATE);
        await wait(100);
      }
    },
    async open(tongue = "hinglish") {
      listener.start(tongue);
      await wait();
      sockets[0]?.says("session_started");
    },
    seconds: () => sockets[0]!.sent.reduce((n, s) => n + atob(s.audio_base_64).length / 2 / LISTEN_RATE, 0),
  };
}

describe("listening through the service", () => {
  it("asks for the microphone first, and for an address only after that", async () => {
    const r = room({ mic: { name: "NotAllowedError" } });
    r.listener.start("hinglish");
    await r.wait();
    expect(r.listener.state).toMatchObject({ phase: "idle", problem: "denied" });
    expect(r.askTicket).not.toHaveBeenCalled();
  });
  it.each([
    ["NotFoundError", "no-microphone"],
    ["NotReadableError", "in-use"],
    ["TypeError", "failed"],
  ])("explains %s", async (name, problem) => {
    const r = room({ mic: { name } });
    r.listener.start("english");
    await r.wait();
    expect(r.listener.state.problem).toBe(problem);
  });

  it("keeps every segment of 60 seconds of mixed speech", async () => {
    const r = room();
    await r.open();
    const said = [
      "मुझे दो मसाला डोसा चाहिए,",
      "but make one of them extra spicy.",
      "और एक पनीर बटर मसाला भी add करना,",
      "total ₹900 के अंदर होना चाहिए.",
      "Peanut बिल्कुल नहीं चाहिए.",
      "और हाँ, delivery to home please.",
    ];
    for (const segment of said) {
      await r.speak(8000);
      r.sockets[0]!.says("partial_transcript", segment.slice(0, 9));
      r.sockets[0]!.says("partial_transcript", segment);
      // The user breathes, and the service closes the segment.
      await r.speak(2000, 0);
      r.sockets[0]!.says("committed_transcript", segment);
    }
    expect(r.listener.state).toMatchObject({ phase: "listening", interim: said.join(" ") });
    expect(r.texts).toEqual([]);
    r.listener.stop();
    expect(r.micOpen).toBe(0);
    await r.wait(500);
    expect(r.texts).toEqual([[said.join(" "), false]]);
    expect(r.transcribe).not.toHaveBeenCalled();
    // Everything that was said reached the service, with silence after it, in pieces that it accepts.
    expect(r.seconds()).toBeCloseTo(61.6, 1);
    for (const s of r.sockets[0]!.sent) {
      expect(s).toMatchObject({ message_type: "input_audio_chunk", commit: false, sample_rate: 16_000 });
      expect(atob(s.audio_base_64).length / 2).toBeLessThanOrEqual(LISTEN_RATE);
    }
  });
  it("sends what was said before the connection was ready", async () => {
    const r = room();
    r.listener.start("hinglish");
    await r.wait();
    await r.speak(1500);
    expect(r.sockets[0]!.sent).toEqual([]);
    r.sockets[0]!.says("session_started");
    expect(r.seconds()).toBeCloseTo(1.5, 1);
  });
  it("waits for the last words after Done and gives them once", async () => {
    const r = room();
    await r.open();
    await r.speak(2000);
    r.sockets[0]!.says("partial_transcript", "ek dosa");
    r.listener.stop();
    r.listener.stop();
    await r.wait(1000);
    expect(r.texts).toEqual([]);
    r.sockets[0]!.says("committed_transcript", "ek dosa add karo");
    await r.wait(3000);
    r.sockets[0]!.says("committed_transcript", "ek dosa add karo");
    await r.wait(9000);
    expect(r.texts).toEqual([["ek dosa add karo", false]]);
    expect(r.phases).toEqual(["asking", "listening", "transcribing", "idle"]);
    expect(r.sockets[0]!.closed).toBe(true);
  });

  it("keeps recording when the connection breaks, and sends the whole recording", async () => {
    const r = room({ recorded: "the whole sentence" });
    await r.open("hindi");
    await r.speak(3000);
    r.sockets[0]!.says("partial_transcript", "the whole");
    r.sockets[0]!.onclose!();
    await r.speak(3000);
    expect(r.listener.state).toMatchObject({ phase: "listening", interim: "the whole" });
    r.listener.stop();
    await r.wait();
    expect(r.texts).toEqual([["the whole sentence", false]]);
    const [audio, tongue] = r.transcribe.mock.calls[0]!;
    expect([audio.byteLength / 32_000, tongue]).toEqual([expect.closeTo(6, 1), "hindi"]);
    expect(r.down).toEqual([]);
  });
  it("sends the recording when the last words never come", async () => {
    const r = room({ recorded: "ek dosa add karo" });
    await r.open();
    await r.speak(1000);
    r.sockets[0]!.says("partial_transcript", "ek dosa");
    r.listener.stop();
    await r.wait(6000);
    expect(r.texts).toEqual([["ek dosa add karo", false]]);
  });
  it("marks half a sentence when nothing else works, and reports it", async () => {
    const r = room();
    await r.open();
    await r.speak(1000);
    r.sockets[0]!.says("partial_transcript", "ek dosa");
    r.sockets[0]!.says("transcriber_error");
    r.listener.stop();
    await r.wait();
    expect([r.texts, r.down]).toEqual([[["ek dosa", true]], ["down"]]);
  });
  it("does not send the recording when the allowance is used up", async () => {
    const r = room({ ticket: { details: { reason: "quota" } }, recorded: "never" });
    r.listener.start("hinglish");
    await r.wait();
    await r.speak(1000);
    r.listener.stop();
    await r.wait();
    expect(r.transcribe).not.toHaveBeenCalled();
    expect([r.listener.state.problem, r.down, r.texts]).toEqual(["quota", ["quota"], []]);
  });

  it("sends nothing more when nobody spoke", async () => {
    const r = room({ recorded: "ghost words" });
    await r.open();
    await r.speak(12_100, 0.001);
    await r.wait(100);
    expect([r.listener.state.problem, r.texts]).toEqual(["nothing-heard", []]);
    expect(r.transcribe).not.toHaveBeenCalled();
  });
  it("stops by itself after a long pause, and after 90 seconds", async () => {
    const pause = room();
    await pause.open();
    await pause.speak(1000);
    await pause.speak(5000, 0);
    expect(pause.listener.state.phase).toBe("listening");
    await pause.speak(1100, 0);
    expect(pause.listener.state.phase).not.toBe("listening");
    const long = room();
    await long.open();
    await long.speak(89_000);
    expect(long.listener.state.phase).toBe("listening");
    await long.speak(1500);
    expect(long.listener.state.phase).not.toBe("listening");
  });
  it("throws everything away on cancel, also while the last words come", async () => {
    for (const stopFirst of [false, true]) {
      const r = room({ recorded: "no" });
      await r.open();
      await r.speak(1000);
      r.sockets[0]!.says("partial_transcript", "yes");
      if (stopFirst) r.listener.stop();
      r.listener.cancel();
      r.sockets[0]!.says("committed_transcript", "yes");
      await r.wait(20_000);
      expect([r.texts, r.micOpen, r.sockets[0]!.closed]).toEqual([[], 0, true]);
      expect(r.listener.state).toMatchObject({ phase: "idle", problem: null });
      expect(r.transcribe).not.toHaveBeenCalled();
    }
  });
  it("closes a microphone that opens after the user has left", async () => {
    const r = room();
    r.listener.start("english");
    r.listener.cancel();
    await r.wait();
    expect([r.micOpen, r.askTicket.mock.calls.length]).toEqual([0, 0]);
  });
  it("keeps the words when the microphone is unplugged, and can start again", async () => {
    const r = room();
    await r.open();
    await r.speak(1000);
    r.sockets[0]!.says("committed_transcript", "one lassi");
    r.lose();
    await r.wait(3100);
    expect(r.texts).toEqual([["one lassi", false]]);
    expect([r.listener.start("english"), r.listener.start("english")]).toEqual([true, false]);
  });
});

describe("Twiggy's voice", () => {
  function stage(stream: (signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>, state = "running") {
    const played: { at: number; seconds: number; stopped: boolean; end: () => void }[] = [];
    const context = {
      state,
      currentTime: 0,
      destination: {},
      resume: vi.fn(() => new Promise(() => {})),
      suspend: vi.fn(() => Promise.resolve()),
      createBuffer: (_: number, length: number, rate: number) => ({
        duration: length / rate,
        copyToChannel: () => {},
      }),
      createBufferSource: () => {
        const node = {
          buffer: null as { duration: number } | null,
          onended: null as (() => void) | null,
          connect: () => {},
          start: (at: number) =>
            played.push(
              Object.assign(entry, { at, seconds: node.buffer!.duration, end: () => node.onended?.() }),
            ),
          stop: () => (entry.stopped = true),
        };
        const entry = { at: 0, seconds: 0, stopped: false, end: () => {} };
        return node;
      },
    };
    const states: boolean[] = [];
    const ask = vi.fn((_text: string, signal: AbortSignal) => stream(signal));
    const player = createPlayer({
      context: () => context as never,
      sound: ask,
      onChange: ({ speaking }) => states.push(speaking),
    });
    return { player, played, states, ask, context };
  }
  const half = () => new Uint8Array(24_000);
  const from = (...parts: Uint8Array[]) =>
    Promise.resolve(
      new ReadableStream<Uint8Array>({
        start(c) {
          parts.forEach((p) => c.enqueue(p));
          c.close();
        },
      }),
    );

  it("plays the pieces one after another and ends after the last", async () => {
    const s = stage(() => from(half(), half()));
    const over = s.player.speak("Namaste");
    await vi.advanceTimersByTimeAsync(10);
    expect(s.played.map((p) => [p.at, p.seconds])).toEqual([
      [0.15, 0.5],
      [0.65, 0.5],
    ]);
    expect(s.player.speaking).toBe(true);
    s.played.forEach((p) => p.end());
    expect(await over).toEqual({ how: "done" });
    expect(s.states).toEqual([true, false]);
  });
  it("is silent at once after stop, and ends the request", async () => {
    let gone: AbortSignal | undefined;
    const s = stage((signal) => {
      gone = signal;
      return Promise.resolve(new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(half()) }));
    });
    const over = s.player.speak("A long story");
    await vi.advanceTimersByTimeAsync(10);
    s.player.stop();
    expect([s.played[0]!.stopped, gone!.aborted, s.player.speaking]).toEqual([true, true, false]);
    void over;
  });
  it("lets another voice take over only when nothing was heard", async () => {
    const error = new Error("quota");
    const none = stage(() => Promise.reject(error));
    expect(await none.player.speak("hi")).toEqual({ how: "failed", error });
    const empty = stage(() => from());
    expect(await empty.player.speak("hi")).toMatchObject({ how: "failed" });
    const torn = stage(() => {
      let n = 0;
      return Promise.resolve(
        new ReadableStream<Uint8Array>({
          pull: (c) => (n++ ? c.error(new Error("lost")) : c.enqueue(half())),
        }),
      );
    });
    expect(await torn.player.speak("hi")).toEqual({ how: "cut" });
  });
  it("sends no text when the browser blocks sound", async () => {
    const s = stage(() => from(half()), "suspended");
    const over = s.player.speak("hi");
    await vi.advanceTimersByTimeAsync(600);
    expect(await over).toEqual({ how: "blocked" });
    expect(s.ask).not.toHaveBeenCalled();
  });
  it("holds the sound where it is while it is paused", async () => {
    const s = stage(() => from(half()));
    const over = s.player.speak("one");
    expect(s.player.phase).toBe("loading");
    await vi.advanceTimersByTimeAsync(10);
    expect(s.player.phase).toBe("playing");
    s.player.pause();
    s.player.unlock();
    expect([s.player.phase, s.player.speaking, s.context.suspend.mock.calls.length]).toEqual([
      "paused",
      true,
      1,
    ]);
    expect(s.context.resume).not.toHaveBeenCalled();
    s.player.resume();
    expect([s.player.phase, s.context.resume.mock.calls.length]).toEqual(["playing", 1]);
    s.played[0]!.end();
    expect(await over).toEqual({ how: "done" });
    expect(s.player.phase).toBe("idle");
  });
  it("replaces the text that it is reading", async () => {
    const s = stage(() => from(half()));
    const first = s.player.speak("one");
    await vi.advanceTimersByTimeAsync(10);
    void s.player.speak("two");
    await vi.advanceTimersByTimeAsync(10);
    expect(s.played.map((p) => p.stopped)).toEqual([true, false]);
    expect(await Promise.race([first, Promise.resolve("open")])).not.toBe("open");
  });
});
