import { addToCart } from "@twiggy/commerce";
import { addToCartInputSchema, cartSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const addToCartTool = defineTool({
  name: "add_to_cart",
  title: "Add to cart",
  description:
    "Add a dish, change its quantity, remove it, or swap it for another with replaces_dish_id. Dishes that break the user's diet or allergies are refused. " +
    "Returns the whole cart. This does not place an order.",
  input: addToCartInputSchema,
  output: cartSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  run: addToCart,
});
