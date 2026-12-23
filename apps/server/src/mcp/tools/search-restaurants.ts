import { searchRestaurants } from "@twiggy/commerce";
import { searchInputSchema, searchResultSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const searchRestaurantsTool = defineTool({
  name: "search_restaurants",
  title: "Search restaurants",
  description:
    "Find open restaurants and matching dishes. The user's diet and allergies are always applied. `blocked` says why " +
    "matching dishes were left out: tell the user, and offer an alternative instead of guessing. Offer only dishes " +
    "from restaurants with `delivers_to_you`. Prices are in " +
    "rupees. Delivery times are simulated.",
  input: searchInputSchema,
  output: searchResultSchema,
  annotations: { readOnlyHint: true },
  run: searchRestaurants,
});
