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
};

const DAY = 86_400_000;

/** Keeps calls inside a free quota: counts requests, waits briefly when that helps, and otherwise fails clearly. */
export function withLimits(provider: LlmProvider, limits: Limits): LlmProvider {
  let sent: number[] = [];
  const wait = async (ms: number, signal: AbortSignal | undefined, otherwise: LlmError) => {
    if (ms > limits.maxWaitMs) throw otherwise;
    try {
      await sleep(ms, undefined, signal ? { signal } : {});
    } catch {
      throw new LlmError(provider.name, "timeout", "The turn ended while waiting for a free slot.");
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
        new LlmError(provider.name, "rate_limited", "Too many requests this minute.", ms),
      );
    }
  }
  return {
    name: provider.name,
    model: provider.model,
    async *stream(request) {
      for (let attempt = 0; ; attempt++) {
        let started = false;
        await takeSlot(request.signal);
        try {
          for await (const event of provider.stream(request)) {
            started = true;
            yield event;
          }
          return;
        } catch (error) {
          if (!(error instanceof LlmError) || !error.temporary || attempt >= limits.retries) throw error;
          await wait(error.retryAfterMs ?? 1000 * 2 ** attempt, request.signal, error);
          if (started) yield { type: "restart", reason: error.kind };
        }
      }
    },
  };
}

/**
 * Asks the next provider when one fails. Only the model call is repeated. Tools that already ran are in the messages
 * with their results, so no action is repeated.
 */
export function withFallback(providers: readonly [LlmProvider, ...LlmProvider[]]): LlmProvider {
  const [first] = providers;
  return {
    name: first.name,
    model: first.model,
    async *stream(request) {
      for (const [i, provider] of providers.entries()) {
        let started = false;
        try {
          for await (const event of provider.stream(request)) {
            started = true;
            yield event;
          }
          return;
        } catch (error) {
          if (!(error instanceof LlmError) || i === providers.length - 1 || request.signal?.aborted)
            throw error;
          console.warn(`${error.message}. Trying ${providers[i + 1]!.name}.`);
          if (started) yield { type: "restart", reason: error.kind };
        }
      }
    },
  };
}
