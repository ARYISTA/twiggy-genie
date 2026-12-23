import { hostHeaderValidationResponse, originValidationResponse } from "@modelcontextprotocol/server";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { type Commerce, CommerceError } from "@twiggy/commerce";
import type { LlmProvider } from "@twiggy/genie";
import { type ApiEnv, requireUser } from "./api/middleware/auth.ts";
import { handleError } from "./api/middleware/errors.ts";
import { rateLimit } from "./api/middleware/rate-limit.ts";
import { authRoutes } from "./api/routes/auth.ts";
import { cartRoutes } from "./api/routes/cart.ts";
import { evalRoutes } from "./api/routes/eval.ts";
import { genieRoutes } from "./api/routes/genie.ts";
import { optionRoutes } from "./api/routes/options.ts";
import { orderRoutes } from "./api/routes/orders.ts";
import { profileRoutes } from "./api/routes/profile.ts";
import { restaurantRoutes } from "./api/routes/restaurants.ts";
import { healthRoutes } from "./health.ts";
import { createMcpEndpoint } from "./mcp/server.ts";
import { webRoutes } from "./web.ts";

const MAX_BODY_BYTES = 64 * 1024;
const AUTH_ATTEMPTS_PER_MINUTE = 20;
/** For one user. Every message can cost several model calls. */
const GENIE_MESSAGES_PER_MINUTE = 10;
const EVAL_TOKENS_PER_MINUTE = 120;

type Options = {
  /** Identifies the caller for rate limits, normally by network address. */
  clientKey: (c: Context) => string;
  /** Host names this server answers to on /mcp, without ports. */
  allowedHosts: string[];
  /** The language model behind Genie. Without one, the rest of the server still works. */
  llm?: LlmProvider | null;
};

export function createApp(ctx: Commerce, { clientKey, allowedHosts, llm }: Options) {
  const app = new Hono();
  app.onError(handleError);
  app.notFound((c) => handleError(new CommerceError("NOT_FOUND", "There is nothing at this address."), c));
  app.use(secureHeaders());
  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => handleError(new CommerceError("VALIDATION_FAILED", "The body is too large."), c),
    }),
  );

  app.get("/health", async (c) => {
    await ctx.db.execute("select 1");
    return c.json({ status: "ok" });
  });

  app.route("/health", healthRoutes(ctx));

  app.route("/", webRoutes());
  app.route("/api/options", optionRoutes(ctx, Boolean(llm)));

  const perMinute = (limit: number) => rateLimit({ limit, windowMs: 60_000, keyOf: clientKey, now: ctx.now });
  app.use("/api/auth/*", perMinute(AUTH_ATTEMPTS_PER_MINUTE));
  app.use("/api/eval/*", perMinute(EVAL_TOKENS_PER_MINUTE));
  app.route("/api/eval", evalRoutes(ctx));
  app.route("/api/auth", authRoutes(ctx));

  const mcp = createMcpEndpoint(ctx);
  const genieLimit = rateLimit({
    limit: GENIE_MESSAGES_PER_MINUTE,
    windowMs: 60_000,
    keyOf: (c: Context<ApiEnv>) => c.get("userId"),
    now: ctx.now,
  });
  for (const [path, routes] of [
    ["/api/profile", profileRoutes(ctx)],
    ["/api/restaurants", restaurantRoutes(ctx)],
    ["/api/cart", cartRoutes(ctx)],
    ["/api/orders", orderRoutes(ctx)],
    ["/api/genie", genieRoutes(llm ? { ctx, provider: llm, mcp } : null)],
  ] as const) {
    // This pattern also matches the bare path.
    app.use(`${path}/*`, requireUser(ctx));
    if (path === "/api/genie") app.on("POST", `${path}/*`, genieLimit);
    app.route(path, routes);
  }

  app.all("/mcp", (c) => {
    // Stops a web page from reaching a local server through DNS rebinding.
    const refused =
      hostHeaderValidationResponse(c.req.raw, allowedHosts) ??
      originValidationResponse(c.req.raw, allowedHosts);
    return refused ?? mcp(c.req.raw);
  });
  return app;
}
