import type { LlmError } from "./types.ts";

export type BreakerSettings = {
  /** Temporary failures in a row before a provider is left alone. */
  failures: number;
  /** How long it is left alone the first time. Every failed trial after that doubles the time. */
  recoveryMs: number;
};
export type BreakerState = "closed" | "open" | "half_open";

const LONGEST_MS = 10 * 60_000;
/** Waiting a few seconds changes nothing about a refused key or a used-up quota. */
const LASTING = new Set(["auth", "quota_exhausted"]);

/**
 * Leaves a failing provider alone for a while, so that users do not wait for it again and again. Afterwards one request
 * tries it, and only a good answer brings it back.
 */
export function createBreaker(settings: BreakerSettings) {
  let failed = 0;
  let openUntil: number | null = null;
  let pause = settings.recoveryMs;
  let trying = false;
  const state = (): BreakerState =>
    openUntil === null ? "closed" : Date.now() < openUntil ? "open" : "half_open";
  const open = (ms: number) => (openUntil = Date.now() + Math.min(ms, LONGEST_MS));
  return {
    state,
    /** Whether a request may go out now. After a pause, only the first one may. */
    take(): boolean {
      const now = state();
      if (now === "closed") return true;
      if (now === "open" || trying) return false;
      trying = true;
      return true;
    },
    succeeded() {
      failed = 0;
      openUntil = null;
      pause = settings.recoveryMs;
      trying = false;
    },
    failed(error: LlmError) {
      const trial = trying;
      trying = false;
      if (LASTING.has(error.kind)) open(LONGEST_MS);
      else if (trial) {
        pause = Math.min(pause * 2, LONGEST_MS);
        open(Math.max(pause, error.retryAfterMs ?? 0));
      } else if (error.temporary && state() !== "open") {
        failed++;
        // The provider says itself how long it wants to be left alone.
        const asked = error.kind === "rate_limited" ? (error.retryAfterMs ?? 0) : 0;
        if (failed >= settings.failures) open(Math.max(pause, asked));
        else if (asked) open(asked);
      }
    },
    /** The request says nothing about the provider: the user's turn ended, or this server's own limit was reached. */
    released() {
      trying = false;
    },
  };
}
export type Breaker = ReturnType<typeof createBreaker>;
