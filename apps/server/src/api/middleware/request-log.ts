import type { MiddlewareHandler } from "hono";

/** One answered request. It holds no query, body, header or address: these can say who someone is or what they eat. */
export type RequestRecord = { event: "request"; method: string; path: string; status: number; ms: number };

/**
 * Records every request when its answer begins. A chat answer goes on after that. `/health/live` is left out while it
 * works, because platforms ask for it all the time.
 */
export const requestLog =
  (record: (request: RequestRecord) => void): MiddlewareHandler =>
  async (c, next) => {
    const begun = performance.now();
    await next();
    const { method, path } = c.req;
    const { status } = c.res;
    if (path === "/health/live" && status === 200) return;
    record({ event: "request", method, path, status, ms: Math.round(performance.now() - begun) });
  };
