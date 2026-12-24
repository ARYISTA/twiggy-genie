// The only code that makes sound. Every effect is played by the browser from the short notes below, so there are no
// audio files to load or license. Sound is off until the user turns it on, and a failure here never reaches the app.

/** wave, frequency in Hz, frequency at the end, start in s, length in s, loudness @typedef {[OscillatorType, number, number, number, number, number]} Note */
/** `rank`: a more important sound replaces a less important one. `gap`: the shortest time in ms before it is played again. @type {Record<string, { rank: number, gap: number, notes: Note[] }>} */
export const SOUNDS = {
  button_click: { rank: 0, gap: 80, notes: [["triangle", 620, 420, 0, 0.045, 0.3]] },
  genie_thinking: {
    rank: 1,
    gap: 3000,
    notes: [
      ["sine", 523, 587, 0, 0.13, 0.22],
      ["sine", 698, 784, 0.13, 0.2, 0.2],
    ],
  },
  add_to_cart: {
    rank: 2,
    gap: 60,
    notes: [
      ["triangle", 300, 640, 0, 0.09, 0.5],
      ["sine", 988, 988, 0.08, 0.16, 0.3],
    ],
  },
  remove_from_cart: { rank: 2, gap: 60, notes: [["triangle", 520, 240, 0, 0.13, 0.42]] },
  checkout: {
    rank: 3,
    gap: 400,
    notes: [
      ["triangle", 784, 784, 0, 0.1, 0.35],
      ["triangle", 1047, 1047, 0.09, 0.26, 0.35],
    ],
  },
  error: {
    rank: 3,
    gap: 500,
    notes: [
      ["triangle", 294, 277, 0, 0.14, 0.45],
      ["triangle", 220, 196, 0.15, 0.24, 0.45],
    ],
  },
  login_success: {
    rank: 4,
    gap: 500,
    notes: [
      ["triangle", 523, 523, 0, 0.12, 0.38],
      ["triangle", 784, 784, 0.1, 0.3, 0.38],
    ],
  },
  signup_success: {
    rank: 4,
    gap: 500,
    notes: [
      ["triangle", 523, 523, 0, 0.11, 0.38],
      ["triangle", 659, 659, 0.09, 0.11, 0.38],
      ["triangle", 784, 784, 0.18, 0.11, 0.38],
      ["triangle", 1047, 1047, 0.27, 0.36, 0.38],
    ],
  },
  order_success: {
    rank: 5,
    gap: 1000,
    notes: [
      ["triangle", 392, 392, 0, 0.13, 0.42],
      ["triangle", 523, 523, 0.12, 0.13, 0.42],
      ["triangle", 659, 659, 0.24, 0.13, 0.42],
      ["triangle", 784, 784, 0.36, 0.5, 0.42],
      ["sine", 523, 523, 0.36, 0.5, 0.25],
      ["sine", 1568, 1568, 0.5, 0.36, 0.14],
    ],
  },
  // A doorbell first.
  order_delivered: {
    rank: 5,
    gap: 1000,
    notes: [
      ["sine", 1319, 1319, 0, 0.4, 0.4],
      ["sine", 1047, 1047, 0.32, 0.5, 0.4],
      ["triangle", 659, 659, 0.85, 0.13, 0.36],
      ["triangle", 784, 784, 0.96, 0.13, 0.36],
      ["triangle", 1047, 1047, 1.07, 0.45, 0.36],
    ],
  },
};
/** @typedef {"button_click" | "genie_thinking" | "add_to_cart" | "remove_from_cart" | "checkout" | "error" | "login_success" | "signup_success" | "order_success" | "order_delivered"} SoundName */

const KEY = "twiggy.sound";
const START = { on: false, volume: 0.6 };
/** Later than this, a sound no longer belongs to what the user sees. */
const TOO_LATE_MS = 1200;
const QUIET_AFTER_MS = 20_000;

/**
 * @param {{
 *   storage: () => Pick<Storage, "getItem" | "setItem">,
 *   makeContext: () => AudioContext,
 *   now?: () => number,
 * }} env
 */
export function createSound({ storage, makeContext, now = () => performance.now() }) {
  let settings = read();
  /** @type {AudioContext | null} */
  let context = null;
  /** @type {GainNode | null} */
  let main = null;
  /** @type {{ rank: number, ends: number, bus: GainNode } | null} */
  let playing = null;
  /** @type {Map<string, number>} */
  const last = new Map();
  /** @type {Set<(settings: { on: boolean, volume: number }) => void>} */
  const listeners = new Set();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let quiet;

  function read() {
    try {
      const saved = JSON.parse(storage().getItem(KEY) ?? "{}");
      const volume = Number(saved.volume ?? START.volume);
      return {
        on: saved.on === true,
        volume: volume >= 0 && volume <= 1 ? volume : START.volume,
      };
    } catch {
      return { ...START };
    }
  }
  /** @param {Partial<typeof START>} change */
  function set(change) {
    settings = { ...settings, ...change };
    try {
      storage().setItem(KEY, JSON.stringify(settings));
    } catch {
      // Storage can be full or blocked. The choice then holds for this page.
    }
    tell();
  }
  function tell() {
    try {
      // Hearing is not linear, so the middle of the slider should sound like half.
      main?.gain.setTargetAtTime(settings.on ? settings.volume ** 2 : 0, context?.currentTime ?? 0, 0.015);
    } catch {
      // The slider still works without sound.
    }
    for (const listener of listeners) listener({ ...settings });
  }
  /** Browsers allow sound only after the user did something, so this runs inside a click, tap or key press. */
  function unlock() {
    if (!settings.on) return;
    try {
      if (!context) {
        context = makeContext();
        main = context.createGain();
        main.gain.value = settings.volume ** 2;
        main.connect(context.destination);
      }
      if (context.state !== "running") context.resume().catch(() => {});
    } catch {
      context = main = null;
    }
  }
  /** @param {SoundName} name */
  function start(name) {
    const sound = SOUNDS[name];
    if (!sound || !context || !main || !settings.on) return false;
    const t = context.currentTime;
    if (playing && playing.ends > t) {
      if (playing.rank > sound.rank) return false;
      playing.bus.gain.setTargetAtTime(0, t, 0.012);
    }
    const bus = context.createGain();
    bus.connect(main);
    let ends = t;
    for (const [wave, from, to, at, length, loud] of sound.notes) {
      const tone = context.createOscillator();
      const shape = context.createGain();
      const [a, z] = [t + at, t + at + length];
      tone.type = wave;
      tone.frequency.setValueAtTime(from, a);
      tone.frequency.exponentialRampToValueAtTime(to, z);
      // A soft start and end. Without them every note clicks.
      shape.gain.setValueAtTime(0.0001, a);
      shape.gain.exponentialRampToValueAtTime(loud, a + 0.008);
      shape.gain.exponentialRampToValueAtTime(0.0001, z);
      tone.connect(shape).connect(bus);
      tone.start(a);
      tone.stop(z + 0.02);
      ends = Math.max(ends, z);
    }
    playing = { rank: sound.rank, ends, bus };
    clearTimeout(quiet);
    // An open audio device costs battery.
    quiet = setTimeout(() => context?.suspend().catch(() => {}), QUIET_AFTER_MS);
    return true;
  }

  return {
    get settings() {
      return { ...settings };
    },
    set,
    unlock,
    /** Another tab changed the settings. */
    reload() {
      settings = read();
      tell();
    },
    /** @param {(settings: { on: boolean, volume: number }) => void} listener */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Never throws and never waits. @param {SoundName} name */
    play(name) {
      try {
        if (!settings.on || !settings.volume || !context) return;
        const at = now();
        if (at - (last.get(name) ?? -Infinity) < (SOUNDS[name]?.gap ?? 0)) return;
        last.set(name, at);
        if (context.state === "running") start(name);
        else
          context
            .resume()
            .then(() => now() - at < TOO_LATE_MS && start(name))
            .catch(() => {});
      } catch {
        // No sound is better than a broken button.
      }
    },
  };
}

export const sound = createSound({
  storage: () => window.localStorage,
  makeContext: () => new AudioContext({ latencyHint: "interactive" }),
});

if (typeof window !== "undefined") {
  for (const gesture of ["pointerdown", "pointerup", "keydown", "click"])
    window.addEventListener(gesture, () => sound.unlock(), { capture: true, passive: true });
  window.addEventListener("click", (e) => {
    const target = /** @type {Element | null} */ (e.target instanceof Element ? e.target : null);
    const control = target?.closest("button, a, summary, .chip, .tile");
    if (
      control &&
      !(/** @type {HTMLButtonElement} */ (control).disabled || control.hasAttribute("data-quiet"))
    )
      sound.play("button_click");
  });
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) sound.reload();
  });
}
