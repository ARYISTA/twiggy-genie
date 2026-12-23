import { Hono } from "hono";
import { addToCart, clearCart, type Commerce, viewCart } from "@twiggy/commerce";
import { addToCartInputSchema } from "@twiggy/contracts";
import { readBody } from "../body.ts";
import type { ApiEnv } from "../middleware/auth.ts";

export const cartRoutes = (ctx: Commerce) =>
  new Hono<ApiEnv>()
    .get("/", async (c) => c.json(await viewCart(ctx, c.get("userId"))))
    .post("/items", async (c) =>
      c.json(await addToCart(ctx, c.get("userId"), await readBody(c, addToCartInputSchema))),
    )
    .delete("/", async (c) => c.json(await clearCart(ctx, c.get("userId"))));
