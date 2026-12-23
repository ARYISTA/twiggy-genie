import { Hono } from "hono";
import { type Commerce, createEvalUser } from "@twiggy/commerce";
import { evalTokenInputSchema } from "@twiggy/contracts";
import { readBody } from "../body.ts";

/** Fixed by the competition brief: a fresh user for every call, and a response that holds only the token. */
export const evalRoutes = (ctx: Commerce) =>
  new Hono().post("/token", async (c) => {
    const { token } = await createEvalUser(ctx, await readBody(c, evalTokenInputSchema));
    return c.json({ token });
  });
