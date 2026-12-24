// Listening through the server's speech service. The browser records, and the words come back while the user speaks.
// Works in every browser with a microphone. Like speech.js, it only ever produces text for the message box.

export const LISTEN_RATE = 16_000;
/** Recording stops by itself after this long, after a long pause, or when nobody speaks. */
const MOST_MS = 90_000;
const PAUSE_MS = 6000;
const NOBODY_MS = 12_000;
/** Silence sent after the last word. The service closes a segment after one second of it. */
const TAIL_MS = 1600;
/** How long to wait for the last words before the whole recording is sent instead. */
const LAST_WORDS_MS = 6000;
const SETTLE_MS = 400;
/**
 * Tells a voice from the noise of the room. The limit follows the quietest sound of the last seconds, so that a soft
 * voice in a quiet room counts, and a fan does not.
 */
export function createVoiceDetector() {
  let noise = 0.002;
  return (/** @type {Float32Array} */ sound) => {
    const level = loudness(sound);
    noise = Math.max(0.0005, level < noise ? level : noise * 1.003);
    return level > Math.min(0.02, Math.max(0.004, noise * 3));
  };
}

/** @typedef {import("./speech.js").Listening} Listening */
/** @typedef {import("./speech.js").ListenProblem} ListenProblem */
/** @typedef {{ close: () => void }} Microphone */

/** Changes the sound to 16-bit samples at `LISTEN_RATE`. Each new sample is the mean of the old ones it covers. @param {number} from */
export function createResampler(from) {
  const step = from / LISTEN_RATE;
  let sum = 0;
  let weight = 0;
  return (/** @type {Float32Array} */ sound) => {
    /** @type {number[]} */
    const out = [];
    for (const sample of sound) {
      let left = 1;
      while (weight + left >= step) {
        const part = step - weight;
        const mean = Math.max(-1, Math.min(1, (sum + sample * part) / step));
        out.push(Math.round(mean * (mean < 0 ? 0x8000 : 0x7fff)));
        left -= part;
        sum = 0;
        weight = 0;
      }
      sum += sample * left;
      weight += left;
    }
    return Int16Array.from(out);
  };
}

/** The words of one recording: closed segments, which never change again, and the open end. */
export function createTranscript() {
  /** @type {string[]} */
  const closed = [];
  let open = "";
  let openSince = true;
  const tidy = (/** @type {string} */ s) => s.replace(/\s+/g, " ").trim();
  return {
    partial(/** @type {string} */ text) {
      open = tidy(text);
      openSince = true;
    },
    commit(/** @type {string} */ text) {
      const segment = tidy(text);
      // The same event twice, with nothing said in between, adds nothing.
      if (segment && (openSince || segment !== closed.at(-1))) closed.push(segment);
      open = "";
      openSince = false;
    },
    get waiting() {
      return open !== "";
    },
    get text() {
      return tidy([...closed, open].join(" "));
    },
  };
}

const loudness = (/** @type {Float32Array} */ sound) =>
  Math.sqrt(sound.reduce((sum, s) => sum + s * s, 0) / (sound.length || 1));
/** @param {Int16Array} samples little-endian, as on every device that has a browser */
function toBase64(samples) {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
/** @param {Int16Array[]} parts */
export function joined(parts) {
  const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** @type {Record<string, ListenProblem>} */
const MIC_PROBLEMS = {
  NotAllowedError: "denied",
  SecurityError: "denied",
  NotFoundError: "no-microphone",
  OverconstrainedError: "no-microphone",
  NotReadableError: "in-use",
  AbortError: "in-use",
};
/**
 * Opens the microphone. Call it from a click.
 * @param {{ onSound: (sound: Float32Array, rate: number) => void, onLost: () => void }} on
 * @returns {Promise<Microphone>}
 */
export async function openMicrophone({ onSound, onLost }) {
  // Made before the first wait, because some browsers allow sound only directly after a click.
  const context = new AudioContext();
  /** @type {MediaStream | null} */
  let stream = null;
  const close = () => {
    stream?.getTracks().forEach((track) => track.stop());
    if (context.state !== "closed") void context.close().catch(() => {});
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    await Promise.all([context.resume(), context.audioWorklet.addModule("/worklet.js")]);
    const node = new AudioWorkletNode(context, "twiggy-ears", { numberOfOutputs: 0 });
    node.port.onmessage = (e) => onSound(e.data, context.sampleRate);
    context.createMediaStreamSource(stream).connect(node);
    // Unplugged, or taken away in the browser's settings.
    stream.getAudioTracks()[0]?.addEventListener("ended", onLost);
    return { close };
  } catch (error) {
    close();
    throw error;
  }
}
export const canRecord = () =>
  Boolean(window.isSecureContext && navigator.mediaDevices && "AudioWorkletNode" in window);

/**
 * Listens until the user presses Done or stops speaking. Has the same shape as `createListener`.
 * @param {{
 *   supported: () => boolean,
 *   microphone: typeof openMicrophone,
 *   ticket: (tongue: string, signal: AbortSignal) => Promise<{ url: string }>,
 *   transcribe: (audio: Uint8Array<ArrayBuffer>, tongue: string, signal: AbortSignal) => Promise<string>,
 *   Socket: new (url: string) => any,
 *   onChange: (state: Listening) => void,
 *   onText: (text: string, about: { unsure: boolean }) => void,
 *   onDown: (reason: string) => void,
 *   now?: () => number,
 * }} options `onText` is called at most once for each `start`. `onDown` tells that the service failed.
 */
export function createLiveListener(options) {
  const {
    microphone,
    ticket,
    transcribe,
    Socket,
    onChange,
    onText,
    onDown,
    now = () => performance.now(),
  } = options;
  /** @type {Listening} */
  let state = { phase: "idle", interim: "", hearing: false, problem: null };
  /** @type {{ stop: () => void, drop: () => void } | null} */
  let session = null;
  const change = (/** @type {Partial<Listening>} */ next) => onChange((state = { ...state, ...next }));

  return {
    get supported() {
      return options.supported();
    },
    get state() {
      return state;
    },
    /** Call this only from a click or key press. Does nothing while it is already listening. @param {string} tongue */
    start(tongue) {
      if (session || !options.supported()) return false;
      const words = createTranscript();
      const gone = new AbortController();
      /** The whole recording, for when the live connection fails. It is dropped with the session. @type {Int16Array[]} */
      const recording = [];
      const isVoice = createVoiceDetector();
      /** @type {Int16Array[]} */
      let unsent = [];
      /** @type {ReturnType<typeof createResampler> | null} */
      let resample = null;
      /** @type {Microphone | null} */
      let mic = null;
      /** @type {any} */
      let socket = null;
      /** @type {"opening" | "open" | "failed"} */
      let line = "opening";
      let reason = "down";
      let spokeAt = -1;
      let closedAt = -1;
      let sending = false;
      /** @type {Set<ReturnType<typeof setTimeout>>} */
      const timers = new Set();
      const later = (/** @type {() => void} */ work, /** @type {number} */ ms) => {
        const timer = setTimeout(() => (timers.delete(timer), session === mine && work()), ms);
        timers.add(timer);
        return timer;
      };
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let settle;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let pause;

      /** Every end comes through here once. @param {string} text @param {{ unsure?: boolean, problem?: ListenProblem | null }} [about] */
      const finish = (text, { unsure = false, problem = null } = {}) => {
        if (session !== mine) return;
        session = null;
        timers.forEach(clearTimeout);
        gone.abort();
        mic?.close();
        recording.length = 0;
        unsent = [];
        if (socket) {
          socket.onmessage = socket.onclose = socket.onerror = null;
          socket.close();
        }
        change({ phase: "idle", interim: "", hearing: false, problem: text ? null : problem });
        if (text) onText(text, { unsure });
      };

      const send = (/** @type {Int16Array} */ samples) =>
        socket.send(
          JSON.stringify({
            message_type: "input_audio_chunk",
            audio_base_64: toBase64(samples),
            commit: false,
            sample_rate: LISTEN_RATE,
          }),
        );
      const flush = (all = false) => {
        if (line !== "open" || !unsent.length) return;
        const samples = joined(unsent);
        // The service asks for pieces of a tenth of a second to one second.
        if (!all && samples.length < LISTEN_RATE / 8) return;
        unsent = [];
        for (let i = 0; i < samples.length; i += LISTEN_RATE) send(samples.subarray(i, i + LISTEN_RATE));
      };
      const lineFailed = (/** @type {string} */ why) => {
        if (session !== mine || line === "failed") return;
        line = "failed";
        reason = why;
        unsent = [];
        // The microphone stays on: the recording is complete, and is sent in one piece at the end.
        if (state.phase === "transcribing") void sendRecording();
      };
      async function sendRecording() {
        if (sending) return;
        sending = true;
        clearTimeout(settle);
        const partly = words.text;
        // Without quota or a valid key, the recording would be refused as well.
        if (reason !== "quota" && reason !== "setup") {
          try {
            const samples = joined(recording);
            const text = await transcribe(new Uint8Array(samples.buffer), tongue, gone.signal);
            if (session !== mine) return;
            return finish(text.trim(), { problem: "nothing-heard" });
          } catch (error) {
            if (session !== mine) return;
            reason = reasonOf(error);
          }
        }
        onDown(reason);
        finish(partly, { unsure: true, problem: reason === "quota" ? "quota" : "service" });
      }
      /** After the last word: ends as soon as nothing more can come. */
      const settled = () => {
        clearTimeout(settle);
        if (state.phase !== "transcribing" || line !== "open" || sending || words.waiting) return;
        // A voice after the last closed segment means that its words are still on their way.
        const missing = spokeAt > closedAt - 900;
        settle = later(
          // Heard a voice but got no word at all: the recording decides.
          () =>
            missing && !words.text ? lineFailed("down") : finish(words.text, { problem: "nothing-heard" }),
          missing ? 3000 : SETTLE_MS,
        );
      };
      const quietFor = (/** @type {number} */ ms) => {
        clearTimeout(pause);
        pause = later(() => mine.stop(), ms);
      };

      const mine = {
        stop() {
          if (state.phase === "asking") return finish("", { problem: "nothing-heard" });
          if (state.phase !== "listening") return;
          mic?.close();
          mic = null;
          clearTimeout(pause);
          change({ phase: "transcribing", hearing: false });
          if (spokeAt < 0 && !words.text) return finish("", { problem: "nothing-heard" });
          if (line === "failed") return void sendRecording();
          unsent.push(new Int16Array((LISTEN_RATE * TAIL_MS) / 1000));
          flush(true);
          later(() => lineFailed("down"), LAST_WORDS_MS);
          settled();
        },
        drop: () => finish(""),
      };
      session = mine;
      change({ phase: "asking", interim: "", hearing: false, problem: null });

      const onSound = (/** @type {Float32Array} */ sound, /** @type {number} */ rate) => {
        if (session !== mine || state.phase !== "listening") return;
        resample ??= createResampler(rate);
        const samples = resample(sound);
        recording.push(samples);
        if (line !== "failed") unsent.push(samples);
        flush();
        if (isVoice(sound)) {
          spokeAt = now();
          quietFor(PAUSE_MS);
        }
        const hearing = spokeAt >= 0 && now() - spokeAt < 400;
        if (hearing !== state.hearing) change({ hearing });
      };
      const lost = () => session === mine && mine.stop();

      microphone({ onSound, onLost: lost }).then(
        (opened) => {
          // The user has already left.
          if (session !== mine) return opened.close();
          mic = opened;
          change({ phase: "listening" });
          quietFor(NOBODY_MS);
          later(() => mine.stop(), MOST_MS);
          // Only now, so that a refused microphone costs nothing.
          void connect();
        },
        (error) => finish("", { problem: MIC_PROBLEMS[error?.name] ?? "failed" }),
      );
      async function connect() {
        try {
          const { url } = await ticket(tongue, gone.signal);
          if (session !== mine) return;
          socket = new Socket(url);
        } catch (error) {
          return lineFailed(reasonOf(error));
        }
        socket.onclose = () => lineFailed("down");
        socket.onerror = () => lineFailed("down");
        socket.onmessage = (/** @type {{ data: string }} */ e) => {
          if (session !== mine || line === "failed") return;
          let event;
          try {
            event = JSON.parse(e.data);
          } catch {
            return;
          }
          const type = event.message_type;
          if (type === "session_started") {
            line = "open";
            flush(state.phase === "transcribing");
            settled();
          } else if (type === "partial_transcript" || type === "committed_transcript") {
            const text = String(event.text ?? "");
            if (type === "partial_transcript") words.partial(text);
            else {
              words.commit(text);
              closedAt = now();
            }
            change({ interim: words.text });
            // Words are the best proof that somebody speaks, however softly.
            if (state.phase === "listening") quietFor(PAUSE_MS);
            settled();
          } else if (type === "quota_exceeded" || type === "auth_error")
            lineFailed(type === "auth_error" ? "setup" : "quota");
          else if (ENDS.has(type)) lineFailed("down");
        };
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
/** The service's own names for what ends a session. Warnings are not among them. */
const ENDS = new Set([
  "error",
  "rate_limited",
  "queue_overflow",
  "resource_exhausted",
  "session_time_limit_exceeded",
  "input_error",
  "invalid_request",
  "chunk_size_exceeded",
  "insufficient_audio_activity",
  "transcriber_error",
  "unaccepted_terms",
]);
/** @param {any} error an `ApiError` */
export const reasonOf = (error) =>
  String(error?.details?.reason ?? (error?.code === "RATE_LIMITED" ? "busy" : "down"));
