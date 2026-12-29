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
import { dishProblems, isJain } from "../policy/policy.ts";
import { availabilityOf } from "./availability.ts";
import { catalogueRows } from "./cache.ts";
import { explainNoMatch } from "./no-match.ts";
import { readQuery, splitRestaurant, withoutVeg } from "./query.ts";

export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;

const DISHES_PER_RESTAURANT = 5;
const MAX_REASONS = 5;

/** The restaurant's free-text description is left out on purpose: it is untrusted and can hold prompt injections. */
const toRestaurant = (ctx: Commerce, r: RestaurantRow, deliveryCity: string): Restaurant => ({
  id: r.id,
  name: r.name,
  city: citySchema.parse(r.city),
  cuisine: r.cuisine,
  rating: r.rating,
  price_band: r.priceBand,
  open_hours: r.openHours,
  accepts_orders: availabilityOf(r, ctx.serviceClock).acceptsOrders,
  delivers_to_you: r.city === deliveryCity,
});

/** Browsing another city is allowed, ordering from it is not. */
const browseOnly = (city: string, deliveryCity: string) =>
  city === deliveryCity
    ? {}
    : {
        notice: `Browse only: restaurants in ${city} do not deliver to ${deliveryCity}. None of these dishes can be ordered.`,
      };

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

/**
 * Open restaurants with dishes that match the filters and the user's profile. Another city can be browsed, but its
 * dishes have no ETA and ordering refuses them.
 */
export async function searchRestaurants(
  ctx: Commerce,
  userId: string,
  rawInput: SearchInput,
): Promise<SearchResult> {
  const { input: read, understood } = readQuery(searchInputSchema.parse(rawInput));
  const names = read.query
    ? await catalogueRows(ctx.db, "restaurant names", async () =>
        ctx.db.select({ name: restaurants.name }).from(restaurants),
      )
    : [];
  const split = splitRestaurant(
    read.query ?? "",
    names.map((r) => r.name),
  );
  const dishesByName = /\bveg/i.test(split.dish) ? [...(await dishNames(ctx)).values()] : [];
  const vegDish = withoutVeg(split.dish, (dish) => dishesByName.some((name) => matchesQuery(dish, name)));
  const wanted = { ...split, dish: vegDish ?? split.dish };
  const input =
    vegDish === null
      ? read
      : {
          ...read,
          veg_only: true,
          query: [vegDish, split.restaurant].filter(Boolean).join(" ") || undefined,
        };
  const user = await getUser(ctx.db, userId);
  const location = await deliveryLocation(ctx.db, user);
  const profile = { diet: user.diet, allergens: [...user.allergens, ...(input.exclude_allergens ?? [])] };

  const city = input.city ?? location.city;
  const destination = city === location.city ? location : null;

  // A city holds about 500 dishes, so filtering here lets search use the same policy code as ordering.
  // The city is the only condition of this query. Every filter and the user's rules follow, on each search anew.
  const rows = await catalogueRows(ctx.db, `city ${city}`, async () =>
    ctx.db
      .select({ r: restaurants, d: dishes })
      .from(restaurants)
      .innerJoin(dishes, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.city, city)),
  );

  // A restaurant's name says nothing about a dish: "Biryani Express 93" sells kathi rolls.
  const rightCuisine = (r: RestaurantRow) =>
    !input.cuisine || r.cuisine.toLowerCase() === input.cuisine.toLowerCase();
  const rightName = (r: RestaurantRow, d: DishRow) =>
    matchesQuery(wanted.dish, `${d.name} ${r.cuisine}`) && matchesQuery(wanted.restaurant, r.name);
  const found = new Map<string, { row: RestaurantRow; dishes: Dish[] }>();
  /** By message, so that each is given once. */
  const reasons = new Map<string, SearchResult["blocked"]["problems"][number]>();
  let blockedCount = 0;
  for (const { r, d } of rows) {
    if (!availabilityOf(r, ctx.serviceClock).acceptsOrders) continue;
    if (input.min_rating !== undefined && r.rating < input.min_rating) continue;
    if (input.veg_only && d.vegType !== "veg") continue;
    if (input.jain_only && !isJain(d)) continue;
    if (input.max_price !== undefined && d.priceRupees > input.max_price) continue;
    if (input.min_spice !== undefined && d.spiceLevel < input.min_spice) continue;
    if (input.max_spice !== undefined && d.spiceLevel > input.max_spice) continue;
    if (!rightCuisine(r) || !rightName(r, d)) continue;
    const dish = toDish(ctx, d, r, destination);
    if (input.max_eta_minutes !== undefined && !(dish.eta && dish.eta.minutes <= input.max_eta_minutes))
      continue;

    const problems = dishProblems(d, profile);
    if (problems.length) {
      blockedCount++;
      for (const { code, message } of problems) {
        if (reasons.size < MAX_REASONS) reasons.set(message, { code, message, dish: d.name });
      }
      continue;
    }
    const entry = found.get(r.id) ?? { row: r, dishes: [] };
    entry.dishes.push(dish);
    found.set(r.id, entry);
  }

  const noMatch = async () => {
    const all = await catalogueRows(ctx.db, "every city", async () =>
      ctx.db
        .select({ r: restaurants, d: dishes })
        .from(restaurants)
        .innerJoin(dishes, eq(dishes.restaurantId, restaurants.id))
        .orderBy(asc(dishes.id)),
    );
    const candidates = all.map(({ r, d }) => {
      const dish = toDish(ctx, d, r, r.city === location.city ? location : null);
      return {
        d,
        r,
        dish,
        rightName: rightName(r, d),
        rightCuisine: rightCuisine(r),
        open: availabilityOf(r, ctx.serviceClock).acceptsOrders,
        eta: dish.eta,
        problems: [
          ...dishProblems(d, profile),
          ...(input.veg_only && d.vegType !== "veg" ? [{ message: `${d.name} is not vegetarian.` }] : []),
          ...(input.jain_only && !isJain(d) ? [{ message: `${d.name} is not Jain.` }] : []),
        ],
      };
    });
    return explainNoMatch({ ...input, ...wanted }, { search: city, delivery: location.city }, candidates);
  };

  const ranked = [...found.values()].sort(
    (a, b) => b.row.rating - a.row.rating || a.row.id.localeCompare(b.row.id),
  );
  return {
    deliver_to: describeLocation(location),
    ...browseOnly(city, location.city),
    total: ranked.length,
    restaurants: ranked.slice(0, input.limit).map(({ row, dishes: matches }) => ({
      ...toRestaurant(ctx, row, location.city),
      matching_dishes: matches.length,
      dishes: matches
        .sort((a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id))
        .slice(0, DISHES_PER_RESTAURANT),
    })),
    blocked: { count: blockedCount, reasons: [...reasons.keys()], problems: [...reasons.values()] },
    ...(understood && {
      understood: {
        ...understood,
        dish: wanted.dish || null,
        ...(vegDish !== null && { veg_only: true }),
        ...(wanted.restaurant && { restaurant: wanted.restaurant }),
      },
    }),
    ...(!ranked.length && { no_match: await noMatch() }),
  };
}

/** The name of every dish by its id, in lower case and without its size, such as "masala dosa". */
export async function dishNames(ctx: Commerce): Promise<Map<string, string>> {
  const rows = await catalogueRows(ctx.db, "dish names", async () =>
    ctx.db.select({ id: dishes.id, name: dishes.name }).from(dishes),
  );
  return new Map(rows.map((d) => [d.id, d.name.replace(/\s*\(.*/, "").toLowerCase()]));
}

/** The full menu. Dishes the user must not have are listed with the reasons, so they can be explained. */
export async function getMenu(ctx: Commerce, userId: string, restaurantId: string): Promise<MenuResult> {
  const user = await getUser(ctx.db, userId);
  const known = await catalogueRows(ctx.db, `menu ${restaurantId}`, async () => {
    const [row] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, restaurantId));
    if (!row) return null;
    const menu = await ctx.db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, row.id))
      .orderBy(asc(dishes.id));
    return { row, menu };
  });
  if (!known) throw new CommerceError("NOT_FOUND", `There is no restaurant ${restaurantId}.`);
  const { row, menu } = known;
  const location = await deliveryLocation(ctx.db, user);
  const restaurant = toRestaurant(ctx, row, location.city);
  const delivers = restaurant.delivers_to_you;
  return {
    restaurant,
    deliver_to: describeLocation(location),
    ...browseOnly(row.city, location.city),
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
