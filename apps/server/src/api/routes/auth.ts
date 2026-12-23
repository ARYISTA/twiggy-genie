import { Hono } from "hono";
import { type Commerce, logIn, logOut, signUp } from "@twiggy/commerce";
import { loginInputSchema, signupInputSchema } from "@twiggy/contracts";
import { readBody } from "../body.ts";
import { type ApiEnv, requireUser } from "../middleware/auth.ts";

export const authRoutes = (ctx: Commerce) =>
  new Hono<ApiEnv>()
    .post("/signup", async (c) => c.json(await signUp(ctx, await readBody(c, signupInputSchema)), 201))
    .post("/login", async (c) => c.json(await logIn(ctx, await readBody(c, loginInputSchema))))
    .post("/logout", requireUser(ctx), async (c) => {
      await logOut(ctx, c.get("token"));
      return c.body(null, 204);
    });
