import { and, asc, desc, eq } from "drizzle-orm";
import {
  type DemoSpeed,
  type Order,
  ORDER_STATUSES,
  type OrderStatus,
  type PlaceOrderResult,
  type TrackedOrder,
} from "@twiggy/contracts";
import { toCartItems } from "../cart/evaluate.ts";
import { type Commerce, type Transaction, withUserLock } from "../context.ts";
import { carts, orderEvents, orderItems, orders, quotes, restaurants } from "../db/schema.ts";
import { CommerceError } from "../errors.ts";
import { addressSnapshot, issueFinalQuote, revalidateQuote, toAddressInput } from "./quotes.ts";
import {
  estimatedDeliveryAt,
  isCancellable,
  isFinal,
  minutesBy,
  nextStepMinutes,
  reachedBy,
  stageOf,
} from "./timeline.ts";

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
  // Only forwards. After a change of speed, rounding can put the current status a millisecond into the future.
  if (!latest || ORDER_STATUSES.indexOf(latest.status) <= ORDER_STATUSES.indexOf(order.status)) return order;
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

async function toTracked(tx: Transaction, order: OrderRow): Promise<TrackedOrder> {
  const stage = isFinal(order.status) ? null : stageOf(order, order.status);
  return {
    ...(await toOrder(tx, order)),
    demo: {
      speed: order.demoSpeed as DemoSpeed,
      server_speed: order.simulatorSpeed,
      accelerated: order.demoSince !== null || order.simulatorSpeed > 1,
      stage: stage && { from: stage.from.toISOString(), to: stage.to.toISOString() },
    },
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

const recentOrders = <T>(
  ctx: Commerce,
  userId: string,
  show: (tx: Transaction, order: OrderRow) => Promise<T>,
): Promise<T[]> =>
  withUserLock(ctx, userId, async (tx) => {
    const rows = await tx
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.placedAt), asc(orders.id))
      .limit(RECENT_ORDERS);
    const result: T[] = [];
    for (const row of rows) result.push(await show(tx, await advance(ctx, tx, row)));
    return result;
  });

/** The user's most recent orders, newest first. */
export const listOrders = (ctx: Commerce, userId: string) => recentOrders(ctx, userId, toOrder);
/** The same orders for the tracking page, with the state of the simulation. */
export const listTrackedOrders = (ctx: Commerce, userId: string) => recentOrders(ctx, userId, toTracked);

async function ownRunningOrder(ctx: Commerce, tx: Transaction, userId: string, orderId: string) {
  const order = await ownOrder(ctx, tx, userId, orderId);
  if (isFinal(order.status)) {
    throw new CommerceError("ORDER_FINISHED", `This order is ${order.status}, so its simulation is over.`, {
      status: order.status,
    });
  }
  return order;
}

/**
 * Runs the simulator faster or slower for one order, from now on. It sets no status: the order still passes through
 * every one of them in `advance`, only sooner. The same speed again changes nothing, so a repeated request is harmless.
 */
export const setOrderSpeed = (
  ctx: Commerce,
  userId: string,
  orderId: string,
  speed: DemoSpeed,
): Promise<TrackedOrder> =>
  withUserLock(ctx, userId, async (tx) => {
    const order = await ownRunningOrder(ctx, tx, userId, orderId);
    if (order.demoSpeed === speed) return toTracked(tx, order);
    const now = ctx.now();
    const [updated] = await tx
      .update(orders)
      .set({ demoSpeed: speed, demoSince: now, demoMinutes: minutesBy(order, now) })
      .where(eq(orders.id, orderId))
      .returning();
    return toTracked(tx, updated!);
  });

/**
 * Moves the simulated time of one order to the start of the next status, and lets `advance` record it as always. When
 * the order is no longer in `from`, nothing changes: a second click must not skip another step.
 */
export const skipOrderStep = (
  ctx: Commerce,
  userId: string,
  orderId: string,
  from: OrderStatus,
): Promise<TrackedOrder> =>
  withUserLock(ctx, userId, async (tx) => {
    const order = await ownRunningOrder(ctx, tx, userId, orderId);
    const minutes = nextStepMinutes(order, order.status);
    if (order.status !== from || minutes === null) return toTracked(tx, order);
    const [updated] = await tx
      .update(orders)
      .set({ demoSince: ctx.now(), demoMinutes: minutes })
      .where(eq(orders.id, orderId))
      .returning();
    return toTracked(tx, await advance(ctx, tx, updated!));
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
