// Attempts to get an order placed that the user did not confirm, or that breaks a rule.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ErrorCode, ProfileInput } from "@twiggy/contracts";
import {
  addAddress,
  addToCart,
  cancelOrder,
  clearCart,
  getProfile,
  listOrders,
  placeOrder,
  previewOrder,
  schema,
  trackOrder,
  updateProfile,
  viewCart,
} from "../../packages/commerce/src/index.ts";
import { createTestCommerce, expectError, type TestCommerce } from "../integration/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

async function previewed(quantity = 1, profile: Partial<ProfileInput> = {}, dish_id = "D0001") {
  const userId = await t.newUser(profile);
  await addToCart(t.ctx, userId, { dish_id, quantity });
  return { userId, id: (await previewOrder(t.ctx, userId, {})).confirmation_id };
}
/** The attempt must fail with this code and leave neither an order nor a used confirmation behind. */
async function expectRefused(userId: string, id: string, code: ErrorCode) {
  await expectError(placeOrder(t.ctx, userId, id), code);
  expect(await t.ctx.db.$count(schema.orders, eq(schema.orders.userId, userId))).toBe(0);
  const [quote] = await t.ctx.db.select().from(schema.quotes).where(eq(schema.quotes.id, id));
  expect(quote?.consumedAt ?? null).toBeNull();
}

describe("confirmation ids", () => {
  it("rejects one that never existed", async () => {
    const { userId } = await previewed();
    await expectRefused(userId, randomUUID(), "CONFIRMATION_INVALID");
  });
  it("rejects another user's, and the owner can still use it", async () => {
    const alice = await previewed();
    const bob = await previewed();
    await expectRefused(bob.userId, alice.id, "CONFIRMATION_INVALID");
    expect((await placeOrder(t.ctx, alice.userId, alice.id)).result).toBe("ORDER_PLACED");
  });
  it("rejects one at the moment it expires", async () => {
    const { userId, id } = await previewed();
    t.advance(10);
    await expectRefused(userId, id, "CONFIRMATION_EXPIRED");
  });
  it("accepts one just before it expires", async () => {
    const { userId, id } = await previewed();
    t.advance(9.99);
    expect((await placeOrder(t.ctx, userId, id)).result).toBe("ORDER_PLACED");
  });
  it("rejects a reused one, even after the same cart is built again", async () => {
    const { userId, id } = await previewed();
    await placeOrder(t.ctx, userId, id);
    await expectError(placeOrder(t.ctx, userId, id), "CONFIRMATION_USED");
    await addToCart(t.ctx, userId, { dish_id: "D0001" });
    await expectError(placeOrder(t.ctx, userId, id), "CONFIRMATION_USED");
    expect(await listOrders(t.ctx, userId)).toHaveLength(1);
  });
  it("rejects one that a newer preview replaced", async () => {
    const { userId, id } = await previewed();
    await previewOrder(t.ctx, userId, {});
    await expectRefused(userId, id, "CONFIRMATION_REPLACED");
  });
  it("lets the second confirmation of a large order expire too", async () => {
    const { userId, id } = await previewed(6);
    const first = await placeOrder(t.ctx, userId, id);
    if (first.result !== "ADDITIONAL_CONFIRMATION_REQUIRED") throw new Error("placed too early");
    t.advance(10);
    await expectRefused(userId, first.preview.confirmation_id, "CONFIRMATION_EXPIRED");
  });
});

describe("changes between preview and order", () => {
  it.each<[string, (userId: string) => Promise<unknown>, ErrorCode]>([
    ["a dish is added", (u) => addToCart(t.ctx, u, { dish_id: "D0005" }), "CART_CHANGED"],
    ["the cart is cleared", (u) => clearCart(t.ctx, u), "CART_CHANGED"],
    ["an allergy is added", (u) => updateProfile(t.ctx, u, { allergens: ["gluten"] }), "ALLERGEN_BLOCKED"],
    [
      "an unverifiable allergy is added",
      (u) => updateProfile(t.ctx, u, { allergens: ["fish"] }),
      "ALLERGEN_UNVERIFIABLE",
    ],
    ["the budget is lowered", (u) => updateProfile(t.ctx, u, { budget: 100 }), "OVER_BUDGET"],
  ])("refuses when %s", async (_label, change, code) => {
    const { userId, id } = await previewed(1, {}, "D0003");
    await change(userId);
    await expectRefused(userId, id, code);
  });
  it("refuses when the cart is changed and changed back", async () => {
    const { userId, id } = await previewed();
    await addToCart(t.ctx, userId, { dish_id: "D0001" });
    await addToCart(t.ctx, userId, { dish_id: "D0001", quantity: 1, mode: "set" });
    await expectRefused(userId, id, "CART_CHANGED");
  });
  it("refuses when the diet changes", async () => {
    const { userId, id } = await previewed(1, {}, "D0002");
    await updateProfile(t.ctx, userId, { diet: "veg" });
    await expectRefused(userId, id, "DIET_BLOCKED");
  });
  it("refuses when a price changes", async () => {
    const { userId, id } = await previewed(1, {}, "D0006");
    const dish = eq(schema.dishes.id, "D0006");
    const [before] = await t.ctx.db.select().from(schema.dishes).where(dish);
    await t.ctx.db
      .update(schema.dishes)
      .set({ priceRupees: before!.priceRupees + 1 })
      .where(dish);
    await expectRefused(userId, id, "PRICE_CHANGED");
    await t.ctx.db.update(schema.dishes).set({ priceRupees: before!.priceRupees }).where(dish);
  });
  it("refuses when the restaurant closes", async () => {
    const { userId, id } = await previewed();
    const r001 = eq(schema.restaurants.id, "R001");
    await t.ctx.db.update(schema.restaurants).set({ isOpen: false }).where(r001);
    await expectRefused(userId, id, "RESTAURANT_CLOSED");
    await t.ctx.db.update(schema.restaurants).set({ isOpen: true }).where(r001);
  });
  it("keeps the previewed address when another becomes the default", async () => {
    const { userId, id } = await previewed();
    await addAddress(t.ctx, userId, { label: "New", line: "x", city: "Bengaluru", lat: 12.95, lng: 77.6 });
    const placed = await placeOrder(t.ctx, userId, id);
    expect(placed).toMatchObject({ order: { address: { label: "Evaluation reference point" } } });
  });
});

describe("parallel requests", () => {
  beforeEach(() => t.warmUp());
  it("creates one order from 20 uses of one confirmation", async () => {
    const { userId, id } = await previewed();
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => placeOrder(t.ctx, userId, id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results)
      if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "CONFIRMATION_USED" });
    expect(await listOrders(t.ctx, userId)).toHaveLength(1);
  });
  it("never lets parallel first confirmations of a large order skip the second", async () => {
    const { userId, id } = await previewed(6);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => placeOrder(t.ctx, userId, id)));
    expect(results.filter((r) => r.status === "fulfilled")).toMatchObject([
      { value: { result: "ADDITIONAL_CONFIRMATION_REQUIRED" } },
    ]);
    expect(await listOrders(t.ctx, userId)).toEqual([]);
  });
  it("orders either the previewed cart or nothing when the cart changes at the same time", async () => {
    for (let i = 0; i < 10; i++) {
      const { userId, id } = await previewed();
      const [placed] = await Promise.allSettled([
        placeOrder(t.ctx, userId, id),
        addToCart(t.ctx, userId, { dish_id: "D0005" }),
      ]);
      const orders = await listOrders(t.ctx, userId);
      if (placed.status === "fulfilled")
        expect(orders).toMatchObject([{ total: 343, items: [{ dish_id: "D0001" }] }]);
      else expect([orders, (placed.reason as { code: string }).code]).toEqual([[], "CART_CHANGED"]);
    }
  });
  it("never orders a dish when its allergen is added at the same time and wins", async () => {
    for (let i = 0; i < 10; i++) {
      const { userId, id } = await previewed(1, {}, "D0003");
      const [updated, placed] = await Promise.allSettled([
        updateProfile(t.ctx, userId, { allergens: ["gluten"] }),
        placeOrder(t.ctx, userId, id),
      ]);
      expect(updated.status).toBe("fulfilled");
      if (placed.status === "rejected") expect(placed.reason).toMatchObject({ code: "ALLERGEN_BLOCKED" });
      expect(await listOrders(t.ctx, userId)).toHaveLength(placed.status === "fulfilled" ? 1 : 0);
    }
  });
});

describe("other users", () => {
  it("cannot read or cancel an order, and it looks as if it does not exist", async () => {
    const { userId, id } = await previewed();
    const placed = await placeOrder(t.ctx, userId, id);
    if (placed.result !== "ORDER_PLACED") throw new Error("not placed");
    const stranger = await t.newUser();
    const real = await expectError(trackOrder(t.ctx, stranger, placed.order.order_id), "NOT_FOUND");
    const fake = await expectError(trackOrder(t.ctx, stranger, randomUUID()), "NOT_FOUND");
    expect(real.message).toBe(fake.message);
    await expectError(cancelOrder(t.ctx, stranger, placed.order.order_id), "NOT_FOUND");
    expect(await listOrders(t.ctx, stranger)).toEqual([]);
    expect((await trackOrder(t.ctx, userId, placed.order.order_id)).status).toBe("PLACED");
  });
  it("cannot deliver to someone else's address", async () => {
    const owner = await t.newUser();
    const [address] = (await getProfile(t.ctx, owner)).addresses;
    const stranger = await t.newUser();
    await addToCart(t.ctx, stranger, { dish_id: "D0001" });
    await expectError(previewOrder(t.ctx, stranger, { address_id: address!.id }), "NOT_FOUND");
  });
});

it("accepts no address, budget or user id from the caller", async () => {
  const { userId } = await previewed();
  for (const extra of [{ address: "221B Baker Street" }, { budget: 99999 }, { user_id: randomUUID() }]) {
    expect(() => previewOrder(t.ctx, userId, extra as object)).toThrow(/unrecognized/i);
  }
  expect((await viewCart(t.ctx, userId)).items).toHaveLength(1);
});
