import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { type Commerce, CommerceError } from "@twiggy/commerce";
import { requireUser } from "./api/middleware/auth.ts";
import { handleError } from "./api/middleware/errors.ts";
import { rateLimit } from "./api/middleware/rate-limit.ts";
import { authRoutes } from "./api/routes/auth.ts";
import { cartRoutes } from "./api/routes/cart.ts";
import { orderRoutes } from "./api/routes/orders.ts";
import { profileRoutes } from "./api/routes/profile.ts";
import { restaurantRoutes } from "./api/routes/restaurants.ts";

const MAX_BODY_BYTES = 64 * 1024;
const AUTH_ATTEMPTS_PER_MINUTE = 20;

/** `clientKey` identifies the caller for login limits, normally by network address. */
export function createApp(ctx: Commerce, clientKey: (c: Context) => string) {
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

  const authLimit = { limit: AUTH_ATTEMPTS_PER_MINUTE, windowMs: 60_000, keyOf: clientKey, now: ctx.now };
  app.use("/api/auth/*", rateLimit(authLimit));
  app.route("/api/auth", authRoutes(ctx));

  for (const [path, routes] of [
    ["/api/profile", profileRoutes(ctx)],
    ["/api/restaurants", restaurantRoutes(ctx)],
    ["/api/cart", cartRoutes(ctx)],
    ["/api/orders", orderRoutes(ctx)],
  ] as const) {
    // This pattern also matches the bare path.
    app.use(`${path}/*`, requireUser(ctx));
    app.route(path, routes);
  }
  return app;
}
