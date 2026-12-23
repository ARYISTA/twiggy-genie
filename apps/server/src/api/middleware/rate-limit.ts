import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { CommerceError } from "@twiggy/commerce";

type Options = { limit: number; windowMs: number; keyOf: (c: Context) => string; now: () => Date };

/** A fixed-window counter in memory. That is enough for one process; several would need a shared store. */
export function rateLimit({ limit, windowMs, keyOf, now }: Options) {
  let windowStart = 0;
  let counts = new Map<string, number>();
  return createMiddleware(async (c, next) => {
    const time = now().getTime();
    if (time - windowStart >= windowMs) {
      windowStart = time;
      counts = new Map();
    }
    const key = keyOf(c);
    const used = (counts.get(key) ?? 0) + 1;
    counts.set(key, used);
    if (used > limit) {
      c.header("Retry-After", String(Math.ceil((windowStart + windowMs - time) / 1000)));
      throw new CommerceError("RATE_LIMITED", "Too many attempts. Wait a moment and try again.");
    }
    await next();
  });
}
