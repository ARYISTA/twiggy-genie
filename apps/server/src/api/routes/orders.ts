import { Hono } from "hono";
import { z } from "zod";
import {
  cancelOrder,
  type Commerce,
  CommerceError,
  listTrackedOrders,
  placeOrder,
  previewOrder,
  setOrderSpeed,
  skipOrderStep,
  trackOrder,
} from "@twiggy/commerce";
import {
  orderSkipInputSchema,
  orderSpeedInputSchema,
  placeOrderInputSchema,
  previewInputSchema,
} from "@twiggy/contracts";
import { readBody } from "../body.ts";
import type { ApiEnv } from "../middleware/auth.ts";

function orderId(value: string): string {
  if (!z.uuid().safeParse(value).success)
    throw new CommerceError("NOT_FOUND", "You have no order with this id.");
  return value;
}

export const orderRoutes = (ctx: Commerce) =>
  new Hono<ApiEnv>()
    .get("/", async (c) => c.json({ orders: await listTrackedOrders(ctx, c.get("userId")) }))
    .post("/preview", async (c) =>
      c.json(await previewOrder(ctx, c.get("userId"), await readBody(c, previewInputSchema))),
    )
    .post("/", async (c) => {
      const { confirmation_id } = await readBody(c, placeOrderInputSchema);
      const result = await placeOrder(ctx, c.get("userId"), confirmation_id);
      return c.json(result, result.result === "ORDER_PLACED" ? 201 : 200);
    })
    .get("/:id", async (c) => c.json(await trackOrder(ctx, c.get("userId"), orderId(c.req.param("id")))))
    .post("/:id/speed", async (c) => {
      const id = orderId(c.req.param("id"));
      const { speed } = await readBody(c, orderSpeedInputSchema);
      return c.json(await setOrderSpeed(ctx, c.get("userId"), id, speed));
    })
    .post("/:id/skip", async (c) => {
      const id = orderId(c.req.param("id"));
      const { from } = await readBody(c, orderSkipInputSchema);
      return c.json(await skipOrderStep(ctx, c.get("userId"), id, from));
    })
    .post("/:id/cancel", async (c) =>
      c.json(await cancelOrder(ctx, c.get("userId"), orderId(c.req.param("id")))),
    );
