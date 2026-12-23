import { asc, eq } from "drizzle-orm";
import {
  type Dish,
  type MenuResult,
  type Restaurant,
  citySchema,
  type SearchInput,
  searchInputSchema,
  type SearchResult,
} from "@twiggy/contracts";
import { type Commerce, getUser } from "../context.ts";
import { dishes, restaurants } from "../db/schema.ts";
import { estimateDelivery, type Point } from "../delivery/eta.ts";
import { deliveryLocation, describeLocation } from "../delivery/location.ts";
import { CommerceError } from "../errors.ts";
import { dishProblems } from "../policy/policy.ts";
import { availabilityOf } from "./availability.ts";

export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;

const DISHES_PER_RESTAURANT = 5;
const MAX_REASONS = 5;

/** The restaurant's free-text description is left out on purpose: it is untrusted and can hold prompt injections. */
const toRestaurant = (ctx: Commerce, r: RestaurantRow): Restaurant => ({
  id: r.id,
  name: r.name,
  city: citySchema.parse(r.city),
  cuisine: r.cuisine,
  rating: r.rating,
  price_band: r.priceBand,
  open_hours: r.openHours,
  accepts_orders: availabilityOf(r, ctx.serviceClock).acceptsOrders,
});

const toDish = (ctx: Commerce, d: DishRow, from: Point, to: Point | null): Dish => ({
  id: d.id,
  name: d.name,
  veg_type: d.vegType,
  jain_friendly: d.jainFriendly,
  spice_level: d.spiceLevel,
  allergens: d.allergens,
  price: d.priceRupees,
  rating: d.rating,
  eta: to && estimateDelivery(d.prepMinutes, from, to, ctx.deliverySpeedKmph),
});

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Every query word must start a word in the text. A plural "s" is ignored, and numbers must match exactly. */
function matchesQuery(query: string, text: string): boolean {
  const available = words(text);
  return words(query).every((q) => {
    if (/^\d+$/.test(q)) return available.includes(q);
    const stem = q.length > 3 ? q.replace(/s$/, "") : q;
    return available.some((w) => w.startsWith(stem));
  });
}

/** Restaurants that can deliver to the user now, with dishes that match the filters and the user's profile. */
export async function searchRestaurants(
  ctx: Commerce,
  userId: string,
  rawInput: SearchInput,
): Promise<SearchResult> {
  const input = searchInputSchema.parse(rawInput);
  const user = await getUser(ctx.db, userId);
  const location = await deliveryLocation(ctx.db, user);
  const profile = { diet: user.diet, allergens: [...user.allergens, ...(input.exclude_allergens ?? [])] };

  // A city holds about 500 dishes, so filtering here lets search use the same policy code as ordering.
  const rows = await ctx.db
    .select({ r: restaurants, d: dishes })
    .from(restaurants)
    .innerJoin(dishes, eq(dishes.restaurantId, restaurants.id))
    .where(eq(restaurants.city, location.city));

  const found = new Map<string, { row: RestaurantRow; dishes: Dish[] }>();
  const reasons = new Set<string>();
  let blockedCount = 0;
  for (const { r, d } of rows) {
    if (!availabilityOf(r, ctx.serviceClock).acceptsOrders) continue;
    if (input.cuisine && r.cuisine.toLowerCase() !== input.cuisine.toLowerCase()) continue;
    if (input.min_rating !== undefined && r.rating < input.min_rating) continue;
    if (input.veg_only && d.vegType !== "veg") continue;
    if (input.max_price !== undefined && d.priceRupees > input.max_price) continue;
    if (input.min_spice !== undefined && d.spiceLevel < input.min_spice) continue;
    if (input.max_spice !== undefined && d.spiceLevel > input.max_spice) continue;
    if (input.query && !matchesQuery(input.query, `${d.name} ${r.name} ${r.cuisine}`)) continue;
    const dish = toDish(ctx, d, r, location);
    if (input.max_eta_minutes !== undefined && dish.eta!.minutes > input.max_eta_minutes) continue;

    const problems = dishProblems(d, profile);
    if (problems.length) {
      blockedCount++;
      for (const p of problems) if (reasons.size < MAX_REASONS) reasons.add(p.message);
      continue;
    }
    const entry = found.get(r.id) ?? { row: r, dishes: [] };
    entry.dishes.push(dish);
    found.set(r.id, entry);
  }

  const ranked = [...found.values()].sort(
    (a, b) => b.row.rating - a.row.rating || a.row.id.localeCompare(b.row.id),
  );
  return {
    deliver_to: describeLocation(location),
    total: ranked.length,
    restaurants: ranked.slice(0, input.limit).map(({ row, dishes: matches }) => ({
      ...toRestaurant(ctx, row),
      matching_dishes: matches.length,
      dishes: matches
        .sort((a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id))
        .slice(0, DISHES_PER_RESTAURANT),
    })),
    blocked: { count: blockedCount, reasons: [...reasons] },
  };
}

/** The full menu. Dishes the user must not have are listed with the reasons, so they can be explained. */
export async function getMenu(ctx: Commerce, userId: string, restaurantId: string): Promise<MenuResult> {
  const user = await getUser(ctx.db, userId);
  const [row] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, restaurantId));
  if (!row) throw new CommerceError("NOT_FOUND", `There is no restaurant ${restaurantId}.`);
  const location = await deliveryLocation(ctx.db, user);
  const delivers = row.city === location.city;
  const restaurant = toRestaurant(ctx, row);
  const menu = await ctx.db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, row.id))
    .orderBy(asc(dishes.id));
  return {
    restaurant,
    deliver_to: describeLocation(location),
    delivers_to_you: delivers,
    dishes: menu.map((d) => {
      const problems = dishProblems(d, user);
      return {
        ...toDish(ctx, d, row, delivers ? location : null),
        can_order: delivers && restaurant.accepts_orders && problems.length === 0,
        problems,
      };
    }),
  };
}
