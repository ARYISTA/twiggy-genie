import { cancelOrder } from "@twiggy/commerce";
import { cancelOrderInputSchema, orderSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const cancelOrderTool = defineTool({
  name: "cancel_order",
  title: "Cancel an order",
  description:
    "Cancel an order at the user's request. This is possible only before the restaurant starts cooking, and it " +
    "cannot be undone.",
  input: cancelOrderInputSchema,
  output: orderSchema,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  run: (ctx, userId, input) => cancelOrder(ctx, userId, input.order_id),
});
