import { z } from "zod";
import { viewCart } from "@twiggy/commerce";
import { cartSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const viewCartTool = defineTool({
  name: "view_cart",
  title: "View the cart",
  description: "Show the cart with current prices, and every problem that would stop it from being ordered.",
  input: z.strictObject({}),
  output: cartSchema,
  annotations: { readOnlyHint: true },
  run: viewCart,
});
