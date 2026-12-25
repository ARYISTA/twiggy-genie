import { setTimeout as sleep } from "node:timers/promises";
import { LlmError, type LlmProvider } from "./types.ts";

export type Limits = {
  requestsPerMinute: number;
  /** Counted in memory since the server started, for one day at a time. */
  requestsPerDay: number;
  /** How often one call is tried again after a temporary failure. */
  retries: number;
  /** The longest wait before a retry or a free slot. A longer one fails straight away. */
  maxWaitMs: number;
  /** Off when another provider can answer: waiting for the same timeout twice would use up the user's turn. */
  retryTimeouts?: boolean;
};

const DAY = 86_400_000;

/** Doubles with every attempt. The random part keeps many waiting users from coming back at the same moment. */
export const backoff = (attempt: number, random = Math.random()) => 500 * 2 ** attempt * (1 + random);

/** Keeps calls inside a free quota: counts requests, waits briefly when that helps, and otherwise fails clearly. */
export function withLimits(provider: LlmProvider, limits: Limits): LlmProvider {
  let sent: number[] = [];
  const wait = async (ms: number, signal: AbortSignal | undefined, otherwise: LlmError) => {
    if (ms > limits.maxWaitMs) throw otherwise;
    try {
      await sleep(ms, undefined, signal ? { signal } : {});
    } catch {
      throw new LlmError(provider.name, "timeout", "The turn ended while waiting for a free slot.", null, {
        own: true,
      });
    }
  };
  async function takeSlot(signal: AbortSignal | undefined) {
    for (;;) {
      const now = Date.now();
      sent = sent.filter((t) => now - t < DAY);
      if (sent.length >= limits.requestsPerDay) {
        throw new LlmError(
          provider.name,
          "quota_exhausted",
          "This server's own daily request limit is reached.",
          null,
          { own: true },
        );
      }
      const oldest = sent.at(-limits.requestsPerMinute);
      if (oldest === undefined || now - oldest >= 60_000) {
        sent.push(now);
        return;
      }
      const ms = 60_000 - (now - oldest);
      await wait(
        ms,
        signal,
        new LlmError(provider.name, "rate_limited", "Too many requests this minute.", ms, { own: true }),
      );
    }
  }
  return {
    name: provider.name,
    model: provider.model,
    async *stream(request) {
      for (let attempt = 0; ; attempt++) {
        let started = false;
        try {
          await takeSlot(request.signal);
          for await (const event of provider.stream(request)) {
            started = true;
            yield event.type === "finish"
              ? { ...event, report: { ...event.report, retries: attempt } }
              : event;
          }
          return;
        } catch (error) {
          if (!(error instanceof LlmError)) throw error;
          error.retries = attempt;
          const again =
            error.temporary &&
            !error.own &&
            attempt < limits.retries &&
            !request.signal?.aborted &&
            (error.kind !== "timeout" || (limits.retryTimeouts ?? true));
          if (!again) throw error;
          await wait(error.retryAfterMs ?? backoff(attempt), request.signal, error);
          if (started) yield { type: "restart", reason: error.kind };
        }
      }
    },
  };
}
