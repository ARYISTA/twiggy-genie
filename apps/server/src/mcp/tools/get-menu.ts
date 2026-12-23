import { getMenu } from "@twiggy/commerce";
import { menuInputSchema, menuResultSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const getMenuTool = defineTool({
  name: "get_menu",
  title: "Get a menu",
  description:
    "List every dish of one restaurant. `can_order` is false when the user must not or cannot order the dish, and " +
    "`problems` says why. An empty `allergens` list means the restaurant lists none, not that the dish is safe.",
  input: menuInputSchema,
  output: menuResultSchema,
  annotations: { readOnlyHint: true },
  run: (ctx, userId, input) => getMenu(ctx, userId, input.restaurant_id),
});
