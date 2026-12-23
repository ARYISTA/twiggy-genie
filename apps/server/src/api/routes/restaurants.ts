import { Hono } from "hono";
import { type Commerce, getMenu, searchRestaurants } from "@twiggy/commerce";
import { searchInputSchema } from "@twiggy/contracts";
import type { ApiEnv } from "../middleware/auth.ts";

const TEXT = new Set(["query", "city", "cuisine"]);

/** Query strings are text, so numbers, booleans and lists are converted before the shared schema checks them. */
function parseSearch(params: Record<string, string | undefined>) {
  const convert = (key: string, value: string): unknown => {
    if (TEXT.has(key)) return value;
    if (key === "exclude_allergens") return value.split(",");
    if (key === "veg_only" || key === "jain_only")
      return value === "true" ? true : value === "false" ? false : value;
    return value.trim() === "" ? value : Number(value);
  };
  return searchInputSchema.parse(
    Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v && convert(k, v)])),
  );
}

export const restaurantRoutes = (ctx: Commerce) =>
  new Hono<ApiEnv>()
    .get("/", async (c) => c.json(await searchRestaurants(ctx, c.get("userId"), parseSearch(c.req.query()))))
    .get("/:id/menu", async (c) => c.json(await getMenu(ctx, c.get("userId"), c.req.param("id"))));
