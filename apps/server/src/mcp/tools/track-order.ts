import { trackOrder } from "@twiggy/commerce";
import { orderSchema, trackOrderInputSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const trackOrderTool = defineTool({
  name: "track_order",
  title: "Track an order",
  description: "Show the status, history and estimated delivery time of an order. Progress is simulated.",
  input: trackOrderInputSchema,
  output: orderSchema,
  annotations: { readOnlyHint: true },
  run: (ctx, userId, input) => trackOrder(ctx, userId, input.order_id),
});
