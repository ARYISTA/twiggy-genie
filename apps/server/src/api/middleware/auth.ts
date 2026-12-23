import { createMiddleware } from "hono/factory";
import { authenticate, type Commerce, CommerceError } from "@twiggy/commerce";

export type ApiEnv = { Variables: { userId: string; token: string } };

/** Sets the user from the bearer token. Routes never read a user id from anywhere else. */
export const requireUser = (ctx: Commerce) =>
  createMiddleware<ApiEnv>(async (c, next) => {
    const token = /^Bearer (\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    if (!token) throw new CommerceError("UNAUTHENTICATED", "Send a bearer token.");
    c.set("userId", (await authenticate(ctx, token)).userId);
    c.set("token", token);
    await next();
  });
