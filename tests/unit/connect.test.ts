import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TIMING, waitUntilReady } from "../../apps/web/public/connect.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const ready = () => Response.json({ status: "ready" });
const starting = () => Response.json({ status: "starting", waiting_for: "database" }, { status: 503 });
const sleepingHost = () => new Response("<html>Bad gateway</html>", { status: 502 });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
/** No answer, as from a host that holds the request while the server starts. */
const silence = () => new Promise<Response>(() => {});

/** Gives these answers in turn, then the last one for ever. */
function wait(...answers: (() => Response | Promise<Response>)[]) {
  const begin = Date.now();
  const states: string[] = [];
  const askedAt: number[] = [];
  const signals: AbortSignal[] = [];
  const done = waitUntilReady({
    onState: (state) => states.push(state),
    fetch: (path, init) => {
      expect(path).toBe("/health/ready");
      signals.push(init.signal!);
      askedAt.push(Date.now() - begin);
      return answers[Math.min(askedAt.length, answers.length) - 1]!();
    },
  });
  return { done, states, askedAt, signals };
}

it("asks once when the server is ready", async () => {
  const w = wait(ready);
  expect(await w.done).toBe(true);
  expect(w.states).toEqual(["connecting", "ready"]);
  await vi.advanceTimersByTimeAsync(TIMING.giveUpMs * 2);
  expect(w.askedAt).toEqual([0]);
  expect(w.states).toEqual(["connecting", "ready"]);
});

it("says that the kitchen is waking up when the first answer is slow", async () => {
  const w = wait(() => new Promise((resolve) => setTimeout(() => resolve(ready()), 6000)));
  await vi.advanceTimersByTimeAsync(TIMING.slowMs - 1);
  expect(w.states).toEqual(["connecting"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(w.states).toEqual(["connecting", "waking"]);
  await vi.advanceTimersByTimeAsync(4000);
  expect(await w.done).toBe(true);
  expect(w.states).toEqual(["connecting", "waking", "ready"]);
  expect(w.askedAt).toHaveLength(1);
});

it("drops a question without an answer and asks again", async () => {
  const w = wait(silence, ready);
  await vi.advanceTimersByTimeAsync(TIMING.attemptMs);
  expect(w.signals[0]!.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(TIMING.firstPauseMs);
  expect(await w.done).toBe(true);
  expect(w.askedAt).toEqual([0, TIMING.attemptMs + TIMING.firstPauseMs]);
});

it("follows a cold start: host, database, ready", async () => {
  const w = wait(offline, sleepingHost, starting, starting, ready);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await w.done).toBe(true);
  expect(w.states).toEqual(["connecting", "waking", "database", "ready"]);
  // The pause doubles.
  expect(w.askedAt).toEqual([0, 1000, 3000, 7000, 15_000]);
});

it("stops when the time is up, and a new try can recover", async () => {
  const w = wait(starting);
  await vi.advanceTimersByTimeAsync(TIMING.giveUpMs);
  expect(await w.done).toBe(false);
  expect(w.states).toEqual(["connecting", "database", "failed"]);
  const pauses = w.askedAt.slice(1).map((at, i) => at - w.askedAt[i]!);
  expect(Math.max(...pauses)).toBe(TIMING.longestPauseMs);
  const asked = w.askedAt.length;
  await vi.advanceTimersByTimeAsync(TIMING.giveUpMs);
  expect(w.askedAt).toHaveLength(asked);
  expect(vi.getTimerCount()).toBe(0);
  expect(await wait(ready).done).toBe(true);
});

it("also stops in time when nothing ever answers", async () => {
  const w = wait(silence);
  await vi.advanceTimersByTimeAsync(TIMING.giveUpMs);
  expect(await w.done).toBe(false);
  expect(w.states).toEqual(["connecting", "waking", "failed"]);
});
