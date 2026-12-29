import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cartSchema } from "@twiggy/contracts";
import { addToCart, clearCart, schema, updateProfile, viewCart } from "../../packages/commerce/src/index.ts";
import { createTestCommerce, expectError, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
let userId: string;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());
beforeEach(async () => {
  userId = await t.newUser();
});
const add = (dish_id: string, quantity = 1, more: object = {}, user = userId) =>
  addToCart(t.ctx, user, { dish_id, quantity, ...more });

describe("changing the cart", () => {
  it("starts empty", async () => {
    expect(cartSchema.parse(await viewCart(t.ctx, userId))).toMatchObject({
      cart_id: null,
      version: 0,
      items: [],
      total: 0,
      problems: [{ code: "CART_EMPTY" }],
    });
  });
  it("adds, sets and removes, and raises the version each time", async () => {
    expect(await add("D0001")).toMatchObject({ version: 1, total: 343, problems: [] });
    expect(await add("D0001")).toMatchObject({ version: 2, total: 686 });
    expect(await add("D0001", 3, { mode: "set" })).toMatchObject({ version: 3, total: 1029 });
    const swapped = await add("D0005");
    expect(swapped.items.map((i) => i.dish_id)).toEqual(["D0001", "D0005"]);
    expect(await add("D0001", 0, { mode: "set" })).toMatchObject({ version: 5, total: 286 });
    expect(await add("D0005", 0, { mode: "set" })).toMatchObject({ version: 6, items: [], restaurant: null });
  });
  it("keeps the version when nothing changes", async () => {
    await add("D0001", 2);
    expect((await add("D0001", 2, { mode: "set" })).version).toBe(1);
    expect((await add("D0001", 0)).version).toBe(1);
  });
  it("loses no update when 10 requests arrive at once", async () => {
    await t.warmUp();
    await Promise.all(Array.from({ length: 10 }, () => add("D0001")));
    expect(await viewCart(t.ctx, userId)).toMatchObject({ version: 10, items: [{ quantity: 10 }] });
  });
  it("holds one restaurant unless replacing is explicit", async () => {
    await add("D0001");
    const other = "D0451"; // R019, also in Bengaluru
    await expectError(add(other), "CART_HAS_OTHER_RESTAURANT");
    expect((await viewCart(t.ctx, userId)).items[0]?.dish_id).toBe("D0001");
    const replaced = await add(other, 1, { replace_cart: true });
    expect(replaced).toMatchObject({ restaurant: { id: "R019" }, items: [{ dish_id: other }] });
    expect(replaced.items).toHaveLength(1);
  });
  it("limits the quantity and rejects unknown dishes", async () => {
    await add("D0001", 50);
    await expectError(add("D0001"), "QUANTITY_LIMIT");
    await expectError(add("D9999"), "NOT_FOUND");
    expect(() => add("D0001", -1)).toThrow();
    expect(() => add("D0001", 1.5)).toThrow();
  });
  it("keeps users apart", async () => {
    await add("D0001");
    const other = await t.newUser();
    expect((await viewCart(t.ctx, other)).items).toEqual([]);
    await clearCart(t.ctx, other);
    expect((await viewCart(t.ctx, userId)).items).toHaveLength(1);
  });
});

describe("rules", () => {
  it.each([
    ["a diet", { diet: "veg" as const }, "D0002", "DIET_BLOCKED"],
    ["an allergy", { allergens: ["tree nuts"] }, "D0003", "ALLERGEN_BLOCKED"],
    ["an allergy nobody reports", { allergens: ["fish"] }, "D0001", "ALLERGEN_UNVERIFIABLE"],
    ["the delivery area", { city: "Pune" as const }, "D0001", "OUT_OF_DELIVERY_AREA"],
    ["a closed restaurant", {}, "D0301", "RESTAURANT_CLOSED"],
  ] as const)(
    "refuses a dish because of %s, and leaves the cart empty",
    async (_label, profile, dish, code) => {
      const user = await t.newUser({
        ...profile,
        allergens: "allergens" in profile ? [...profile.allergens] : [],
      });
      await expectError(add(dish, 1, {}, user), code);
      expect((await viewCart(t.ctx, user)).items).toEqual([]);
    },
  );
  it("shows an over-budget cart with alternatives", async () => {
    const user = await t.newUser({ budget: 400 });
    const cart = await add("D0001", 2, {}, user);
    expect(cart.problems).toMatchObject([
      { code: "OVER_BUDGET", details: { total: 686, limit: 400, over_by: 286 } },
    ]);
    expect(cart.problems[0]?.details?.alternatives).toMatchObject({
      quantities: [{ dish_id: "D0001", quantity: 1 }],
    });
  });
  it("flags dishes already in the cart after an allergy is added, and still lets them be removed", async () => {
    await add("D0003", 2);
    await updateProfile(t.ctx, userId, { allergens: ["gluten"] });
    expect((await viewCart(t.ctx, userId)).problems).toMatchObject([
      { code: "ALLERGEN_BLOCKED", details: { dish_id: "D0003" } },
    ]);
    await expectError(add("D0003"), "ALLERGEN_BLOCKED");
    expect((await add("D0003", 1, { mode: "set" })).items[0]?.quantity).toBe(1);
    expect((await add("D0003", 0, { mode: "set" })).items).toEqual([]);
  });
  it("uses live prices", async () => {
    await add("D0010");
    const [dish] = await t.ctx.db.select().from(schema.dishes).where(eq(schema.dishes.id, "D0010"));
    await t.ctx.db.update(schema.dishes).set({ priceRupees: 111 }).where(eq(schema.dishes.id, "D0010"));
    expect((await viewCart(t.ctx, userId)).total).toBe(111);
    await t.ctx.db
      .update(schema.dishes)
      .set({ priceRupees: dish!.priceRupees })
      .where(eq(schema.dishes.id, "D0010"));
  });
});
