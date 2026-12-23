import { and, asc, desc, eq } from "drizzle-orm";
import { type Order, type PlaceOrderResult } from "@twiggy/contracts";
import { toCartItems } from "../cart/evaluate.ts";
import { type Commerce, type Transaction, withUserLock } from "../context.ts";
import { carts, orderEvents, orderItems, orders, quotes, restaurants } from "../db/schema.ts";
import { CommerceError } from "../errors.ts";
import { addressSnapshot, issueFinalQuote, revalidateQuote, toAddressInput } from "./quotes.ts";
import { estimatedDeliveryAt, isCancellable, isFinal, reachedBy } from "./timeline.ts";

type OrderRow = typeof orders.$inferSelect;
const RECENT_ORDERS = 20;

/**
 * Creates the order for a confirmation id, exactly once. Everything is checked again under the user lock, and either
 * all of it is saved or nothing is. Above ₹2,000 the first call creates no order: it returns a second confirmation id.
 */
export function placeOrder(ctx: Commerce, userId: string, confirmationId: string): Promise<PlaceOrderResult> {
  return withUserLock(ctx, userId, async (tx, user) => {
    const valid = await revalidateQuote(ctx, tx, user, confirmationId);
    const { quote, cart, address } = valid;
    const now = ctx.now();
    await tx.update(quotes).set({ state: "consumed", consumedAt: now }).where(eq(quotes.id, quote.id));

    if (quote.stage === "high_value_first") {
      return {
        result: "ADDITIONAL_CONFIRMATION_REQUIRED",
        message:
          `No order was placed. The total of ₹${cart.total} is above ₹2,000, so ask the user to confirm again, ` +
          "then use the new confirmation id.",
        preview: await issueFinalQuote(ctx, tx, user, valid),
      };
    }

    const [order] = await tx
      .insert(orders)
      .values({
        userId,
        quoteId: quote.id,
        restaurantId: cart.restaurant.id,
        address: addressSnapshot(address),
        totalRupees: cart.total,
        prepMinutes: cart.eta.prep_minutes,
        travelMinutes: cart.eta.travel_minutes,
        simulatorSpeed: ctx.simulatorSpeed,
        placedAt: now,
      })
      .returning();
    await tx.insert(orderItems).values(
      cart.lines.map((l) => ({
        orderId: order!.id,
        dishId: l.dishId,
        name: l.name,
        quantity: l.quantity,
        unitPriceRupees: l.priceRupees,
      })),
    );
    await tx.insert(orderEvents).values({ orderId: order!.id, status: "PLACED", occurredAt: now });
    await tx.update(carts).set({ status: "ordered" }).where(eq(carts.id, cart.cart.id));
    return { result: "ORDER_PLACED", order: await toOrder(tx, order!) };
  });
}

/**
 * Records every status the simulator has reached by now. It runs when an order is read, so no background job is
 * needed and the history is the same however often anyone looks.
 */
async function advance(ctx: Commerce, tx: Transaction, order: OrderRow): Promise<OrderRow> {
  if (isFinal(order.status)) return order;
  const reached = reachedBy(order, ctx.now());
  const latest = reached.at(-1);
  if (!latest || latest.status === order.status) return order;
  await tx
    .insert(orderEvents)
    .values(reached.map((s) => ({ orderId: order.id, status: s.status, occurredAt: s.at })))
    .onConflictDoNothing();
  const [updated] = await tx
    .update(orders)
    .set({ status: latest.status })
    .where(eq(orders.id, order.id))
    .returning();
  return updated!;
}

async function toOrder(tx: Transaction, order: OrderRow): Promise<Order> {
  const [restaurant] = await tx
    .select({ id: restaurants.id, name: restaurants.name })
    .from(restaurants)
    .where(eq(restaurants.id, order.restaurantId));
  const items = await tx
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(orderItems.dishId));
  const history = await tx
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, order.id))
    .orderBy(asc(orderEvents.occurredAt), asc(orderEvents.status));
  return {
    order_id: order.id,
    status: order.status,
    restaurant: restaurant!,
    items: toCartItems(items.map((i) => ({ ...i, priceRupees: i.unitPriceRupees }))),
    total: order.totalRupees,
    address: toAddressInput(order.address),
    placed_at: order.placedAt.toISOString(),
    estimated_delivery_at: estimatedDeliveryAt(order).toISOString(),
    can_cancel: isCancellable(order.status),
    history: history.map((h) => ({ status: h.status, at: h.occurredAt.toISOString() })),
  };
}

async function ownOrder(ctx: Commerce, tx: Transaction, userId: string, orderId: string): Promise<OrderRow> {
  const [order] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)));
  if (!order) throw new CommerceError("NOT_FOUND", "You have no order with this id.");
  return advance(ctx, tx, order);
}

/** One order, or the most recent one when no id is given. */
export const trackOrder = (ctx: Commerce, userId: string, orderId?: string): Promise<Order> =>
  withUserLock(ctx, userId, async (tx) => {
    if (orderId) return toOrder(tx, await ownOrder(ctx, tx, userId, orderId));
    const [latest] = await tx
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.placedAt), asc(orders.id))
      .limit(1);
    if (!latest) throw new CommerceError("NOT_FOUND", "You have no orders yet.");
    return toOrder(tx, await advance(ctx, tx, latest));
  });

/** The user's most recent orders, newest first. */
export const listOrders = (ctx: Commerce, userId: string): Promise<Order[]> =>
  withUserLock(ctx, userId, async (tx) => {
    const rows = await tx
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.placedAt), asc(orders.id))
      .limit(RECENT_ORDERS);
    const result: Order[] = [];
    for (const row of rows) result.push(await toOrder(tx, await advance(ctx, tx, row)));
    return result;
  });

/** Allowed only until the restaurant starts cooking. */
export const cancelOrder = (ctx: Commerce, userId: string, orderId: string): Promise<Order> =>
  withUserLock(ctx, userId, async (tx) => {
    const order = await ownOrder(ctx, tx, userId, orderId);
    if (!isCancellable(order.status)) {
      throw new CommerceError(
        "ORDER_NOT_CANCELLABLE",
        `This order is ${order.status} and cannot be cancelled.`,
        {
          status: order.status,
        },
      );
    }
    await tx.insert(orderEvents).values({ orderId, status: "CANCELLED", occurredAt: ctx.now() });
    const [cancelled] = await tx
      .update(orders)
      .set({ status: "CANCELLED" })
      .where(eq(orders.id, orderId))
      .returning();
    return toOrder(tx, cancelled!);
  });
