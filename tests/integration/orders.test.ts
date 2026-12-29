import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orderSchema, placeOrderResultSchema, previewSchema, type ProfileInput } from "@twiggy/contracts";
import {
  addAddress,
  addToCart,
  cancelOrder,
  deleteUser,
  getProfile,
  listOrders,
  placeOrder,
  previewOrder,
  schema,
  trackOrder,
  viewCart,
} from "../../packages/commerce/src/index.ts";
import { createConversation } from "../../packages/genie/src/conversations.ts";
import { createTestCommerce, expectError, START, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

/** A user with D0001 (₹343, 10 minutes of prep) in the cart. */
async function customer(quantity = 1, profile: Partial<ProfileInput> = {}) {
  const userId = await t.newUser(profile);
  await addToCart(t.ctx, userId, { dish_id: "D0001", quantity });
  return userId;
}
async function order(ctx = t.ctx) {
  const userId = await customer();
  const { confirmation_id } = await previewOrder(ctx, userId, {});
  const placed = await placeOrder(ctx, userId, confirmation_id);
  if (placed.result !== "ORDER_PLACED") throw new Error("not placed");
  return { userId, order: placed.order };
}

describe("deleting a user", () => {
  const { users, carts, addresses, accessTokens, quotes, orders, conversations } = schema;
  /** How many rows each table holds for this user. */
  const rowsOf = (userId: string) =>
    Promise.all([
      t.ctx.db.$count(users, eq(users.id, userId)),
      ...[carts, addresses, accessTokens, quotes, orders, conversations].map((table) =>
        t.ctx.db.$count(table, eq(table.userId, userId)),
      ),
    ]);

  it("removes everything of a user with orders, two linked confirmations and a chat, and nobody else's", async () => {
    const { userId, order: placed } = await order();
    // Above ₹2,000 the second confirmation points to the first.
    await addToCart(t.ctx, userId, { dish_id: "D0001", quantity: 6 });
    const first = await previewOrder(t.ctx, userId, {});
    expect((await placeOrder(t.ctx, userId, first.confirmation_id)).result).not.toBe("ORDER_PLACED");
    await createConversation(t.ctx, userId);
    const other = await order();
    const before = await rowsOf(other.userId);
    expect(await rowsOf(userId)).toEqual([1, 2, 1, 1, 3, 1, 1]);

    await deleteUser(t.ctx, userId);
    expect(await rowsOf(userId)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    for (const table of [schema.orderItems, schema.orderEvents]) {
      expect(await t.ctx.db.$count(table, eq(table.orderId, placed.order_id))).toBe(0);
    }
    expect(await rowsOf(other.userId)).toEqual(before);
    await expectError(getProfile(t.ctx, userId), "UNAUTHENTICATED");
    await expectError(deleteUser(t.ctx, userId), "UNAUTHENTICATED");
  });
  it("waits for an order that is being placed, so none is left without a user", async () => {
    const userId = await customer();
    const { confirmation_id } = await previewOrder(t.ctx, userId, {});
    await t.warmUp();
    const [placed, deleted] = await Promise.allSettled([
      placeOrder(t.ctx, userId, confirmation_id),
      deleteUser(t.ctx, userId),
    ]);
    expect(deleted.status).toBe("fulfilled");
    if (placed.status === "rejected") expect(placed.reason).toMatchObject({ code: "UNAUTHENTICATED" });
    expect(await rowsOf(userId)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("preview", () => {
  it("shows exactly what will be ordered and creates no order", async () => {
    const userId = await customer(2);
    const preview = previewSchema.parse(await previewOrder(t.ctx, userId, {}));
    expect(preview).toMatchObject({
      restaurant: { id: "R001" },
      items: [{ dish_id: "D0001", quantity: 2, unit_price: 343, line_total: 686 }],
      total: 686,
      address: { city: "Bengaluru", label: "Evaluation reference point" },
      eta: { prep_minutes: 10, simulated: true },
      needs_additional_confirmation: false,
      expires_at: new Date(t.ctx.now().getTime() + 10 * 60_000).toISOString(),
    });
    expect(await listOrders(t.ctx, userId)).toEqual([]);
  });
  it("can deliver to a chosen saved address", async () => {
    const userId = await customer();
    const atRestaurant = {
      label: "Office",
      line: "x",
      city: "Bengaluru" as const,
      lat: 13.04221,
      lng: 77.61355,
    };
    await addAddress(t.ctx, userId, atRestaurant);
    const [first] = (await getProfile(t.ctx, userId)).addresses;
    expect((await previewOrder(t.ctx, userId, {})).address).toEqual(atRestaurant);
    expect((await previewOrder(t.ctx, userId, { address_id: first!.id })).address.label).toBe(first!.label);
  });
  it("refuses an empty cart", async () => {
    await expectError(previewOrder(t.ctx, await t.newUser(), {}), "CART_EMPTY");
  });
  it("refuses a total over the profile budget or this order's limit", async () => {
    const error = await expectError(
      previewOrder(t.ctx, await customer(2, { budget: 500 }), {}),
      "OVER_BUDGET",
    );
    expect(error.message).toBe("The total is ₹686, which is ₹186 over the ₹500 budget in your profile.");
    await expectError(previewOrder(t.ctx, await customer(1), { max_total: 300 }), "OVER_BUDGET");
    await expectError(
      previewOrder(t.ctx, await customer(2, { budget: 500 }), { max_total: 5000 }),
      "OVER_BUDGET",
    );
  });
});

describe("placing", () => {
  it("creates the order and starts a new, empty cart", async () => {
    const { userId, order: placed } = await order();
    expect(orderSchema.parse(placed)).toMatchObject({ status: "PLACED", total: 343, can_cancel: true });
    expect(await viewCart(t.ctx, userId)).toMatchObject({ cart_id: null, items: [] });
    expect(await listOrders(t.ctx, userId)).toEqual([placed]);
  });
  it("needs two separate confirmations above ₹2,000", async () => {
    const userId = await customer(6); // ₹2,058
    const preview = await previewOrder(t.ctx, userId, {});
    expect(preview.needs_additional_confirmation).toBe(true);
    const first = placeOrderResultSchema.parse(await placeOrder(t.ctx, userId, preview.confirmation_id));
    if (first.result !== "ADDITIONAL_CONFIRMATION_REQUIRED") throw new Error("placed too early");
    expect(first.preview.confirmation_id).not.toBe(preview.confirmation_id);
    expect(await listOrders(t.ctx, userId)).toEqual([]);
    await expectError(placeOrder(t.ctx, userId, preview.confirmation_id), "CONFIRMATION_USED");
    const second = await placeOrder(t.ctx, userId, first.preview.confirmation_id);
    expect(second).toMatchObject({ result: "ORDER_PLACED", order: { total: 2058 } });
  });
  it("applies the budget and the ₹2,000 rule separately", async () => {
    const blocked = await expectError(
      previewOrder(t.ctx, await customer(6, { budget: 400 }), {}),
      "OVER_BUDGET",
    );
    expect(blocked.details).toMatchObject({ needs_additional_confirmation: true });
    const userId = await customer(6, { budget: 5000 });
    const { confirmation_id } = await previewOrder(t.ctx, userId, {});
    expect((await placeOrder(t.ctx, userId, confirmation_id)).result).toBe(
      "ADDITIONAL_CONFIRMATION_REQUIRED",
    );
  });
});

describe("tracking and cancelling", () => {
  it("moves through every status in order, and the history never changes", async () => {
    const { userId, order: placed } = await order();
    const travel = (Date.parse(placed.estimated_delivery_at) - Date.parse(placed.placed_at)) / 60_000 - 10;
    expect(travel).toBeGreaterThan(0);
    const status = async () => (await trackOrder(t.ctx, userId, placed.order_id)).status;
    const seen = [await status()];
    for (const minutes of [1, 1, 8, travel]) {
      t.advance(minutes);
      seen.push(await status());
    }
    expect(seen).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    const done = await trackOrder(t.ctx, userId, placed.order_id);
    expect(done.history.map((h) => h.status)).toEqual(seen);
    expect(done.history.at(-1)?.at).toBe(placed.estimated_delivery_at);
    t.advance(500);
    expect(await trackOrder(t.ctx, userId, placed.order_id)).toEqual(done);
  });
  it("tracks the most recent order when no id is given", async () => {
    const { userId } = await order();
    t.advance(1);
    await addToCart(t.ctx, userId, { dish_id: "D0005" });
    const second = await placeOrder(t.ctx, userId, (await previewOrder(t.ctx, userId, {})).confirmation_id);
    if (second.result !== "ORDER_PLACED") throw new Error("not placed");
    expect((await trackOrder(t.ctx, userId)).order_id).toBe(second.order.order_id);
    await expectError(trackOrder(t.ctx, await t.newUser()), "NOT_FOUND");
  });
  it("records skipped statuses when nobody was watching", async () => {
    const { userId, order: placed } = await order();
    t.advance(300);
    expect((await trackOrder(t.ctx, userId, placed.order_id)).history).toHaveLength(5);
  });
  it("keeps the customer's estimate the same at demo speed", async () => {
    const demo = { ...t.ctx, simulatorSpeed: 60 };
    const { userId, order: placed } = await order(demo);
    const estimate = Date.parse(placed.estimated_delivery_at) - Date.parse(placed.placed_at);
    expect(estimate).toBeGreaterThan(10 * 60_000);
    t.advance(2);
    expect(await trackOrder(demo, userId, placed.order_id)).toMatchObject({
      status: "DELIVERED",
      estimated_delivery_at: placed.estimated_delivery_at,
    });
  });
  it("cancels before cooking, and stays cancelled", async () => {
    const { userId, order: placed } = await order();
    t.advance(1);
    expect(await cancelOrder(t.ctx, userId, placed.order_id)).toMatchObject({
      status: "CANCELLED",
      can_cancel: false,
    });
    t.advance(300);
    const later = await trackOrder(t.ctx, userId, placed.order_id);
    expect(later.history.map((h) => h.status)).toEqual(["PLACED", "ACCEPTED", "CANCELLED"]);
    await expectError(cancelOrder(t.ctx, userId, placed.order_id), "ORDER_NOT_CANCELLABLE");
  });
  it("cannot be cancelled once cooking has started, even if nobody read the status", async () => {
    const { userId, order: placed } = await order();
    t.advance(2);
    await expectError(cancelOrder(t.ctx, userId, placed.order_id), "ORDER_NOT_CANCELLABLE");
  });
});

it("uses the injected clock everywhere", () =>
  expect(t.ctx.now().getTime()).toBeGreaterThan(START.getTime()));
