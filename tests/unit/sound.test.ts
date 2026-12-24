import { describe, expect, it, vi } from "vitest";
import { createSound, SOUNDS, type SoundName } from "../../apps/web/public/sound.js";

/** Counts the sounds that start. A browser's AudioContext is not available here. */
function browser({ state = "running", broken = false } = {}) {
  const started: number[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const node = () => ({ gain: param(), connect: (next: unknown) => next });
  const context = {
    state,
    currentTime: 0,
    destination: {},
    resume: vi.fn(() => {
      if (broken) return Promise.reject(new Error("NotAllowedError"));
      context.state = "running";
      return Promise.resolve();
    }),
    suspend: vi.fn(() => Promise.resolve()),
    createGain: vi.fn(node),
    createOscillator: () => ({
      type: "sine",
      frequency: param(),
      connect: (next: unknown) => next,
      start: (at: number) => started.push(at),
      stop: vi.fn(),
    }),
  };
  const saved = new Map<string, string>();
  const clock = { ms: 0 };
  const makeContext = vi.fn(() => context as never);
  const open = () =>
    createSound({
      storage: () => ({
        getItem: (k) => saved.get(k) ?? null,
        setItem: (k, v) => void saved.set(k, v),
      }),
      makeContext,
      now: () => clock.ms,
    });
  const notes = (name: SoundName) => SOUNDS[name]!.notes.length;
  return { open, context, started, saved, clock, makeContext, notes };
}

describe("sound settings", () => {
  it("are off at first, and nothing touches the audio device", () => {
    const { open, makeContext, started } = browser();
    const sound = open();
    expect(sound.settings).toEqual({ on: false, volume: 0.6 });
    sound.unlock();
    sound.play("order_success");
    expect(makeContext).not.toHaveBeenCalled();
    expect(started).toEqual([]);
  });
  it("are kept for the next visit", () => {
    const { open } = browser();
    open().set({ on: true, volume: 0.25 });
    expect(open().settings).toEqual({ on: true, volume: 0.25 });
  });
  it.each(["not json", '{"on":"yes","volume":7}', "null"])("ignore damaged values: %s", (text) => {
    const { open, saved } = browser();
    saved.set("twiggy.sound", text);
    expect(open().settings).toEqual({ on: false, volume: 0.6 });
  });
  it("work without storage", () => {
    const sound = createSound({
      storage: () => {
        throw new Error("SecurityError");
      },
      makeContext: () => {
        throw new Error("none");
      },
    });
    sound.set({ on: true });
    expect(sound.settings.on).toBe(true);
  });
});

describe("playing", () => {
  it("waits for a user gesture before it opens the audio device", () => {
    const { open, makeContext, started, notes } = browser();
    const sound = open();
    sound.set({ on: true });
    sound.play("add_to_cart");
    expect(makeContext).not.toHaveBeenCalled();
    sound.unlock();
    sound.play("add_to_cart");
    expect(started).toHaveLength(notes("add_to_cart"));
  });
  it("is silent when muted or at volume 0", () => {
    const { open, started } = browser();
    const sound = open();
    sound.set({ on: true });
    sound.unlock();
    sound.set({ on: false });
    sound.play("checkout");
    sound.set({ on: true, volume: 0 });
    sound.play("checkout");
    expect(started).toEqual([]);
  });
  it("does not repeat a sound too soon, and lets the important one win", () => {
    const { open, started, clock, notes, context } = browser();
    const sound = open();
    sound.set({ on: true });
    sound.unlock();
    sound.play("genie_thinking");
    sound.play("genie_thinking");
    expect(started).toHaveLength(notes("genie_thinking"));
    sound.play("order_success");
    const both = notes("genie_thinking") + notes("order_success");
    expect(started).toHaveLength(both);
    clock.ms = 200;
    sound.play("button_click");
    expect(started).toHaveLength(both);
    // After the fanfare, a click is heard again.
    context.currentTime = 5;
    clock.ms = 5000;
    sound.play("button_click");
    expect(started).toHaveLength(both + 1);
  });
  it("resumes a sleeping device, but does not play a sound that comes too late", async () => {
    const { open, started, clock, context, notes } = browser();
    const sound = open();
    sound.set({ on: true });
    sound.unlock();
    context.state = "suspended";
    sound.play("order_delivered");
    await Promise.resolve();
    expect(started).toHaveLength(notes("order_delivered"));
    context.state = "suspended";
    context.currentTime = 9;
    clock.ms = 5000;
    sound.play("error");
    clock.ms = 6500;
    await Promise.resolve();
    expect(started).toHaveLength(notes("order_delivered"));
  });
  it("never throws, whatever the browser does", async () => {
    const blocked = browser({ state: "suspended", broken: true });
    const sound = blocked.open();
    sound.set({ on: true });
    expect(() => (sound.unlock(), sound.play("order_success"))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve));
    expect(blocked.started).toEqual([]);
    const faulty = browser();
    faulty.context.createGain.mockImplementation(() => {
      throw new Error("InvalidStateError");
    });
    const other = faulty.open();
    other.set({ on: true });
    expect(() => (other.unlock(), other.play("error"))).not.toThrow();
  });
  it("keeps every effect short", () => {
    for (const [name, { notes }] of Object.entries(SOUNDS))
      expect(Math.max(...notes.map(([, , , at, length]) => at + length)), name).toBeLessThan(1.6);
  });
});
