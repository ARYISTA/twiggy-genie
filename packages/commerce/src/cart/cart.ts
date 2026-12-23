import { and, count, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type AddToCartInput,
  addToCartInputSchema,
  type Cart,
  MAX_QUANTITY,
  type otherRestaurantSchema,
} from "@twiggy/contracts";
import {
  alsoAvoiding,
  type Commerce,
  getUser,
  type Transaction,
  type User,
  withUserLock,
} from "../context.ts";
import { cartItems, carts, dishes, restaurants } from "../db/schema.ts";
import { deliveryLocation } from "../delivery/location.ts";
import { CommerceError, throwIfProblems } from "../errors.ts";
import { dishProblems } from "../policy/policy.ts";
import { activeCart, type CartRow, evaluateCart, restaurantProblems, toCart } from "./evaluate.ts";

const currentCart = async (ctx: Commerce, tx: Transaction, user: User) =>
  toCart(await evaluateCart(ctx, tx, user, await deliveryLocation(tx, user)), user);

export async function viewCart(ctx: Commerce, userId: string): Promise<Cart> {
  const user = await getUser(ctx.db, userId);
  return toCart(await evaluateCart(ctx, ctx.db, user, await deliveryLocation(ctx.db, user)), user);
}

/** Raises the version, which invalidates every quote made for the previous contents. */
async function touch(tx: Transaction, cart: CartRow, restaurantId: string | null) {
  await tx
    .update(carts)
    .set({ version: sql`${carts.version} + 1`, restaurantId, updatedAt: sql`now()` })
    .where(eq(carts.id, cart.id));
}

/**
 * Adds a dish, sets its quantity, or swaps it for another one. A dish that breaks the user's diet or allergies is refused here, before it ever
 * reaches the cart. A cart over budget is allowed, with a problem listed, but it cannot be previewed or ordered.
 * A swap or a replaced cart must end within budget. Any failure undoes everything, so the old cart is never half gone.
 */
export function addToCart(ctx: Commerce, userId: string, rawInput: AddToCartInput): Promise<Cart> {
  const input = addToCartInputSchema.parse(rawInput);
  return withUserLock(ctx, userId, async (tx, profile) => {
    const user = alsoAvoiding(profile, input.exclude_allergens);
    const [found] = await tx
      .select({ dish: dishes, restaurant: restaurants })
      .from(dishes)
      .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
      .where(eq(dishes.id, input.dish_id));
    if (!found) throw new CommerceError("NOT_FOUND", `There is no dish ${input.dish_id}.`);
    const { dish, restaurant } = found;

    let cart = await activeCart(tx, userId);
    const expected = input.expected_cart;
    if (
      expected &&
      (cart?.id !== expected.cart_id ||
        cart.version !== expected.version ||
        (expected.restaurant_id !== undefined && restaurant.id !== expected.restaurant_id))
    ) {
      throw new CommerceError("CART_CHANGED", "The cart is no longer the one this change was meant for.");
    }
    const [line] = cart
      ? await tx
          .select()
          .from(cartItems)
          .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)))
      : [];
    const before = line?.quantity ?? 0;
    const swap = input.replaces_dish_id !== undefined && input.replaces_dish_id !== dish.id;
    const [old] =
      swap && cart
        ? await tx
            .select()
            .from(cartItems)
            .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.replaces_dish_id!)))
        : [];
    if (swap && !old) {
      throw new CommerceError("NOT_FOUND", `The cart has no dish ${input.replaces_dish_id} to replace.`);
    }
    const wanted = input.quantity ?? old?.quantity ?? 1;
    if (swap && wanted === 0) {
      throw new CommerceError("VALIDATION_FAILED", "A swap needs a quantity of at least 1.");
    }
    // A swap adds to what is there, because the user did not ask to change other dishes.
    const quantity = swap || input.mode === "add" ? before + wanted : wanted;
    if (quantity === before) return currentCart(ctx, tx, user);
    if (quantity > MAX_QUANTITY) {
      throw new CommerceError("QUANTITY_LIMIT", `The limit is ${MAX_QUANTITY} of one dish.`, {
        limit: MAX_QUANTITY,
      });
    }

    // Reducing or removing is always allowed, even if the dish or restaurant is no longer orderable.
    if (quantity > before) {
      throwIfProblems([
        ...dishProblems(dish, user),
        ...restaurantProblems(ctx, restaurant, await deliveryLocation(tx, user)),
      ]);
    }

    const { total: totalBefore, lines } = await evaluateCart(ctx, tx, user, await deliveryLocation(tx, user));
    const otherRestaurant = Boolean(cart?.restaurantId && cart.restaurantId !== restaurant.id);
    cart ??= (await tx.insert(carts).values({ userId, version: 0 }).returning())[0]!;
    if (cart.restaurantId && otherRestaurant) {
      if (!input.replace_cart) {
        const [current] = await tx
          .select({ id: restaurants.id, name: restaurants.name })
          .from(restaurants)
          .where(eq(restaurants.id, cart.restaurantId));
        throw new CommerceError(
          "CART_HAS_OTHER_RESTAURANT",
          "The cart has dishes from another restaurant. Ask the user before replacing it.",
          {
            cart_id: cart.id,
            version: cart.version,
            restaurant: current!,
            new_restaurant: { id: restaurant.id, name: restaurant.name },
            dish_name: dish.name,
            quantity,
            items: lines.map(({ name, quantity }) => ({ name, quantity })),
          } satisfies z.infer<typeof otherRestaurantSchema>,
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    }

    if (old) {
      await tx.delete(cartItems).where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, old.dishId)));
    }
    if (quantity === 0) {
      await tx.delete(cartItems).where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)));
    } else {
      await tx
        .insert(cartItems)
        .values({ cartId: cart.id, dishId: dish.id, quantity })
        .onConflictDoUpdate({ target: [cartItems.cartId, cartItems.dishId], set: { quantity } });
    }
    const [left] = await tx.select({ n: count() }).from(cartItems).where(eq(cartItems.cartId, cart.id));
    await touch(tx, cart, left!.n > 0 ? restaurant.id : null);
    const after = await evaluateCart(ctx, tx, user, await deliveryLocation(tx, user), {
      maxTotal: input.max_total,
    });
    const over = after.problems.find((p) => p.code === "OVER_BUDGET");
    const mustFit = otherRestaurant || input.max_total !== undefined || (swap && after.total > totalBefore);
    if (over && mustFit) throwIfProblems([over]);
    return toCart(after, user);
  });
}

export const clearCart = (ctx: Commerce, userId: string): Promise<Cart> =>
  withUserLock(ctx, userId, async (tx, user) => {
    const cart = await activeCart(tx, userId);
    if (cart?.restaurantId) {
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await touch(tx, cart, null);
    }
    return currentCart(ctx, tx, user);
  });
