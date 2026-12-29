import { Hono } from "hono";
import { catalogueCacheStats, type Commerce } from "@twiggy/commerce";
import type { ProviderHealth } from "@twiggy/genie";

export type Readiness = { status: "ready" } | { status: "starting"; waiting_for: "database" | "catalogue" };

const ANSWER_WITHIN_MS = 3000;
/** After this, a check that never came back is replaced by a new one. */
const FORGET_AFTER_MS = 15_000;

/**
 * `/live` says that the process answers and never uses the database, so a platform can ask often without keeping a
 * sleeping database awake. `/genie` says how the model providers and the catalogue cache are doing. `/ready` says that
 * orders can be taken: the database answers and the catalogue is loaded. The bare path checks the same, and says `ok`.
 */
export function healthRoutes(
  { db }: Pick<Commerce, "db">,
  answerWithinMs = ANSWER_WITHIN_MS,
  providers: () => ProviderHealth[] = () => [],
) {
  const check = async (): Promise<Readiness> => {
    try {
      const { rows } = await db.execute<{ loaded: boolean }>(
        "select exists(select 1 from restaurants) and exists(select 1 from dishes) as loaded",
      );
      return rows[0]?.loaded ? { status: "ready" } : { status: "starting", waiting_for: "catalogue" };
    } catch (error) {
      // 42P01: the database answers, but the migrations have not run.
      const { code, cause } = error as { code?: string; cause?: { code?: string } };
      const noTables = (cause?.code ?? code) === "42P01";
      return { status: "starting", waiting_for: noTables ? "catalogue" : "database" };
    }
  };
  // Everyone who asks at the same time shares one query, so waiting visitors cannot use up the connections.
  let running: { result: Promise<Readiness>; since: number } | null = null;
  const current = () => {
    if (running && performance.now() - running.since < FORGET_AFTER_MS) return running.result;
    const mine = { result: check(), since: performance.now() };
    running = mine;
    void mine.result.then(() => {
      if (running === mine) running = null;
    });
    return mine.result;
  };

  const app = new Hono();
  app.use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });
  app.get("/live", (c) => c.json({ status: "live" }));
  // Counted in memory since the start, for all users together. No text, user or key is part of it.
  app.get("/genie", (c) => {
    const known = providers();
    // The first one that may be asked now. The default never changes by itself.
    const active = known.find((p) => p.circuit === "closed") ?? null;
    return c.json({
      active_provider: active?.provider ?? null,
      providers: known,
      catalogue_cache: catalogueCacheStats(db),
    });
  });
  const inTime = async () => {
    let timer: NodeJS.Timeout | undefined;
    const tooSlow = new Promise<Readiness>((resolve) => {
      timer = setTimeout(resolve, answerWithinMs, { status: "starting", waiting_for: "database" });
    });
    const result = await Promise.race([current(), tooSlow]);
    clearTimeout(timer);
    return result;
  };
  app.get("/ready", async (c) => {
    const result = await inTime();
    return c.json(result, result.status === "ready" ? 200 : 503);
  });
  app.get("/", async (c) => {
    const result = await inTime();
    return result.status === "ready" ? c.json({ status: "ok" }) : c.json(result, 503);
  });
  return app;
}
