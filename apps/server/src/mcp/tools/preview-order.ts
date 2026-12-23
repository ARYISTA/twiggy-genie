import { previewOrder } from "@twiggy/commerce";
import { previewInputSchema, previewSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const previewOrderTool = defineTool({
  name: "preview_order",
  title: "Preview the order",
  description:
    "Check the cart and get a confirmation_id. Show the user the items, total, address and delivery time, then stop " +
    "and wait for a clear yes. This does not place an order. Any cart change needs a new preview.",
  input: previewInputSchema,
  output: previewSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  run: previewOrder,
});
