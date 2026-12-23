import { and, asc, eq } from "drizzle-orm";
import type { Cart, Eta, Problem } from "@twiggy/contracts";
import { availabilityOf } from "../catalog/availability.ts";
import type { DishRow, RestaurantRow } from "../catalog/catalog.ts";
import type { Commerce, Executor, User } from "../context.ts";
import { cartItems, carts, dishes, restaurants } from "../db/schema.ts";
import { estimateDelivery } from "../delivery/eta.ts";
import type { DeliveryLocation } from "../delivery/location.ts";
import { dishProblems } from "../policy/policy.ts";
import { budgetProblem, needsAdditionalConfirmation, type PricedLine, totalOf } from "../pricing/pricing.ts";

export type CartRow = typeof carts.$inferSelect;
export type EvaluatedCart = {
  cart: CartRow | null;
  restaurant: RestaurantRow | null;
  lines: PricedLine[];
  total: number;
  eta: Eta | null;
  problems: Problem[];
};

export async function activeCart(db: Executor, userId: string): Promise<CartRow | null> {
  const [cart] = await db
    .select()
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "active")));
  return cart ?? null;
}

/** Reasons this restaurant cannot serve this location now. */
export function restaurantProblems(ctx: Commerce, r: RestaurantRow, location: DeliveryLocation): Problem[] {
  const problems: Problem[] = [];
  const availability = availabilityOf(r, ctx.serviceClock);
  if (!availability.acceptsOrders) {
    const why = availability.reason === "closed" ? "is closed" : `is only open ${r.openHours}`;
    problems.push({ code: "RESTAURANT_CLOSED", message: `${r.name} ${why} and cannot take orders now.` });
  }
  if (r.city !== location.city) {
    problems.push({
      code: "OUT_OF_DELIVERY_AREA",
      message: `${r.name} is in ${r.city} and does not deliver to ${location.city}.`,
    });
  }
  return problems;
}

/**
 * The one set of ordering rules. Viewing, previewing and placing all call it with live data, so a rule cannot apply
 * at one step and be missed at another. `lockCatalogue` keeps prices and availability fixed until the transaction ends.
 */
export async function evaluateCart(
  ctx: Commerce,
  db: Executor,
  user: User,
  location: DeliveryLocation,
  { maxTotal, lockCatalogue = false }: { maxTotal?: number | undefined; lockCatalogue?: boolean } = {},
): Promise<EvaluatedCart> {
  const cart = await activeCart(db, user.id);
  const empty = { cart, restaurant: null, lines: [], total: 0, eta: null };
  const nothing: Problem = { code: "CART_EMPTY", message: "The cart is empty." };
  if (!cart?.restaurantId) return { ...empty, problems: [nothing] };

  const itemsQuery = db
    .select({ d: dishes, quantity: cartItems.quantity })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(dishes.id));
  const restaurantQuery = db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId));
  const [restaurant] = await (lockCatalogue ? restaurantQuery.for("share") : restaurantQuery);
  const items = await (lockCatalogue ? itemsQuery.for("share", { of: dishes }) : itemsQuery);
  if (!restaurant || !items.length) return { ...empty, problems: [nothing] };

  const lines = items.map(({ d, quantity }) => ({
    dishId: d.id,
    name: d.name,
    quantity,
    priceRupees: d.priceRupees,
  }));
  const problems = [
    ...restaurantProblems(ctx, restaurant, location),
    ...items.flatMap(({ d }) =>
      dishProblems(d, user).map((p) => ({ ...p, details: { ...p.details, dish_id: d.id } })),
    ),
  ];
  const overBudget = budgetProblem(
    lines,
    await allowedMenu(db, user, restaurant.id),
    user.budgetRupees,
    maxTotal,
  );
  if (overBudget) problems.push(overBudget);

  const slowest = Math.max(...items.map(({ d }) => d.prepMinutes));
  return {
    cart,
    restaurant,
    lines,
    total: totalOf(lines),
    eta:
      restaurant.city === location.city
        ? estimateDelivery(slowest, restaurant, location, ctx.deliverySpeedKmph)
        : null,
    problems,
  };
}

async function allowedMenu(db: Executor, user: User, restaurantId: string): Promise<DishRow[]> {
  const menu = await db.select().from(dishes).where(eq(dishes.restaurantId, restaurantId));
  return menu.filter((d) => dishProblems(d, user).length === 0);
}

export const toCartItems = (lines: readonly PricedLine[]) =>
  lines.map((l) => ({
    dish_id: l.dishId,
    name: l.name,
    quantity: l.quantity,
    unit_price: l.priceRupees,
    line_total: l.priceRupees * l.quantity,
  }));

export const toCart = (e: EvaluatedCart, user: User): Cart => ({
  cart_id: e.cart?.id ?? null,
  version: e.cart?.version ?? 0,
  restaurant: e.restaurant && { id: e.restaurant.id, name: e.restaurant.name },
  items: toCartItems(e.lines),
  total: e.total,
  budget: user.budgetRupees,
  eta: e.eta,
  needs_additional_confirmation: needsAdditionalConfirmation(e.total),
  problems: e.problems,
});
