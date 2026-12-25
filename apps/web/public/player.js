// Plays a voice from the server while it is still being made. The sound is plain samples, which every browser can play.

export const SPEAK_RATE = 24_000;
/** A little sound is kept ahead, so that a slow network does not tear words apart. */
const AHEAD_S = 0.15;
/** The first sound must come in this time. */
const FIRST_MS = 12_000;

/** Puts bytes together to 16-bit samples. A piece from the network can end in the middle of one. */
export function createSampler() {
  /** @type {number | null} */
  let half = null;
  return (/** @type {Uint8Array} */ bytes) => {
    const all = half === null ? bytes : Uint8Array.of(half, ...bytes);
    half = all.length % 2 ? /** @type {number} */ (all.at(-1)) : null;
    const view = new DataView(all.buffer, all.byteOffset, all.length - (all.length % 2));
    const out = new Float32Array(view.byteLength / 2);
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
    return out;
  };
}

/**
 * Reads one text at a time.
 * @param {{
 *   context: () => AudioContext,
 *   sound: (text: string, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>,
 *   onChange: (state: { speaking: boolean }) => void,
 *   onPhase?: () => void,
 * }} options `onPhase` tells that the first sound came, or that it was paused or goes on.
 */
export function createPlayer({ context: make, sound, onChange, onPhase = () => {} }) {
  /** @type {AudioContext | null} */
  let context = null;
  /** @type {{ gone: AbortController, playing: Set<AudioBufferSourceNode> } | null} */
  let current = null;
  /** @type {"loading" | "playing" | "paused"} */
  let phase = "loading";
  const end = () => {
    if (!current) return;
    const { gone, playing } = current;
    current = null;
    gone.abort();
    for (const node of playing) {
      node.onended = null;
      node.stop();
    }
    onChange({ speaking: false });
  };
  return {
    get speaking() {
      return current !== null;
    },
    /** @returns {"idle" | "loading" | "playing" | "paused"} */
    get phase() {
      return current ? phase : "idle";
    },
    /** Holds the sound where it is. What still comes from the network waits behind it. */
    pause() {
      if (!current || phase !== "playing") return;
      phase = "paused";
      void context?.suspend().catch(() => {});
      onPhase();
    },
    resume() {
      if (!current || phase !== "paused") return;
      phase = "playing";
      void context?.resume().catch(() => {});
      onPhase();
    },
    /** Browsers allow sound only after a click or a key. Call this in one, before there is anything to play. */
    unlock() {
      try {
        context ??= make();
        if (context.state === "suspended" && this.phase !== "paused") void context.resume().catch(() => {});
      } catch {
        // No sound on this device. `speak` then says so.
      }
    },
    stop: end,
    /**
     * Resolves when it is over: "done", "stopped" by the user, "blocked" by the browser, or "failed" before anything was
     * heard, so that another voice can take over. What breaks off later is "cut": it must not be read twice.
     * @param {string} text @returns {Promise<{ how: "done" | "stopped" | "blocked" | "cut" } | { how: "failed", error: unknown }>}
     */
    async speak(text) {
      end();
      const mine = {
        gone: new AbortController(),
        playing: /** @type {Set<AudioBufferSourceNode>} */ (new Set()),
      };
      current = mine;
      phase = "loading";
      onChange({ speaking: true });
      let heard = false;
      const late = setTimeout(() => mine.gone.abort(), FIRST_MS);
      try {
        this.unlock();
        const out = context;
        if (!out) throw new Error("This device plays no sound.");
        if (out.state !== "running")
          await Promise.race([out.resume(), new Promise((done) => setTimeout(done, 500))]);
        if (current !== mine) return { how: "stopped" };
        // Asked before the text is sent, so that nothing is made that nobody can hear.
        if (/** @type {string} */ (out.state) !== "running") return (end(), { how: "blocked" });
        const reader = (await sound(text, mine.gone.signal)).getReader();
        const samples = createSampler();
        let next = 0;
        /** @type {() => void} */
        let silent = () => {};
        for (;;) {
          const { done, value } = await reader.read();
          if (current !== mine) return (void reader.cancel().catch(() => {}), { how: "stopped" });
          if (done) break;
          const part = samples(value);
          if (!part.length) continue;
          const buffer = out.createBuffer(1, part.length, SPEAK_RATE);
          buffer.copyToChannel(part, 0);
          const node = out.createBufferSource();
          node.buffer = buffer;
          node.connect(out.destination);
          next = Math.max(next, out.currentTime + (heard ? 0.02 : AHEAD_S));
          node.start(next);
          next += buffer.duration;
          mine.playing.add(node);
          node.onended = () => (mine.playing.delete(node), mine.playing.size || silent());
          if (!heard) clearTimeout(late);
          if (!heard) {
            heard = true;
            phase = "playing";
            onPhase();
          }
        }
        if (!heard) throw new Error("The voice made no sound.");
        if (mine.playing.size)
          await new Promise((/** @type {(v?: unknown) => void} */ done) => {
            silent = done;
            mine.gone.signal.addEventListener("abort", done);
          });
        if (current !== mine) return { how: "stopped" };
        end();
        return { how: "done" };
      } catch (error) {
        if (current !== mine) return { how: "stopped" };
        end();
        return heard ? { how: "cut" } : { how: "failed", error };
      } finally {
        clearTimeout(late);
      }
    },
  };
}
