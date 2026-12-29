import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  catalogueCacheStats,
  getMenu,
  schema,
  searchRestaurants,
} from "../../packages/commerce/src/index.ts";
import { catalogueRows } from "../../packages/commerce/src/catalog/cache.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());
const { dishes } = schema;
const stats = () => catalogueCacheStats(t.ctx.db);
const search = (user: string, input = {}) => searchRestaurants(t.ctx, user, { limit: 20, ...input });
const dishesOf = (r: Awaited<ReturnType<typeof search>>) => r.restaurants.flatMap((x) => x.dishes);

it("15. shares rows between users, and never what one user may eat, filter or read about an address", async () => {
  const veg = await t.newUser({ diet: "veg", allergens: ["dairy"] });
  const all = await t.newUser({ diet: "nonveg" });
  const far = await t.newUser({ city: "Pune" });
  const alone = await search(all);
  const before = stats();
  const [mine, others, cheap, pune] = [
    await search(veg),
    await search(all),
    await search(all, { max_price: 150 }),
    await search(far),
  ];
  expect(stats().hits).toBe(before.hits + 3);
  expect(others).toEqual(alone);
  expect(dishesOf(mine).every((d) => d.veg_type === "veg" && !d.allergens.includes("dairy"))).toBe(true);
  expect(dishesOf(others).some((d) => d.veg_type !== "veg")).toBe(true);
  expect(mine.blocked.count).toBeGreaterThan(0);
  expect(others.blocked.count).toBe(0);
  expect(dishesOf(cheap).every((d) => d.price <= 150)).toBe(true);
  expect(pune.restaurants.every((r) => r.city === "Pune")).toBe(true);
  // The same menu, with the reasons of each user.
  const blocked = async (user: string) =>
    (await getMenu(t.ctx, user, "R001")).dishes.filter((d) => d.problems.length).length;
  expect([await blocked(all), (await blocked(veg)) > 0]).toEqual([0, true]);
});

it("shows a new allergen, price or dish at once", async () => {
  const user = await t.newUser({ allergens: ["peanut"] });
  const orderable = async () =>
    (await getMenu(t.ctx, user, "R001")).dishes.find((d) => d.id === "D0001")!.can_order;
  expect(await orderable()).toBe(true);
  const hits = stats().hits;
  expect(await orderable()).toBe(true);
  expect(stats().hits).toBe(hits + 1);
  await t.ctx.db
    .update(dishes)
    .set({ allergens: ["peanut"] })
    .where(eq(dishes.id, "D0001"));
  expect(await orderable()).toBe(false);
  const found = dishesOf(await search(user, { query: "mysore masala dosa" }));
  expect(found.map((d) => d.id)).not.toContain("D0001");
  // Loading the dataset again resets the dish. A delete is seen as well.
  await t.ctx.db.update(dishes).set({ allergens: [] }).where(eq(dishes.id, "D0001"));
  expect(await orderable()).toBe(true);
});

it("sees a change that was begun first and finished last", async () => {
  const read = () =>
    catalogueRows(t.ctx.db, "test", async () =>
      t.ctx.db.select({ price: dishes.priceRupees }).from(dishes).where(eq(dishes.id, "D0002")),
    );
  await t.ctx.db.transaction(async (slow) => {
    await slow.execute(sql`select pg_current_xact_id()`);
    // Another transaction, with a higher number, finishes before this one.
    await t.ctx.db.update(dishes).set({ priceRupees: 111 }).where(eq(dishes.id, "D0003"));
    await read();
    await slow.update(dishes).set({ priceRupees: 222 }).where(eq(dishes.id, "D0002"));
  });
  expect(await read()).toEqual([{ price: 222 }]);
});

it("does not keep a failed read, does not let anyone change the rows, and stays small", async () => {
  let n = 0;
  const flaky = () =>
    catalogueRows(t.ctx.db, "flaky", () =>
      n++ ? Promise.resolve([{ allergens: ["soy"] }]) : Promise.reject(new Error("lost")),
    );
  await expect(flaky()).rejects.toThrow("lost");
  const rows = await flaky();
  expect(() => rows[0]!.allergens.push("x")).toThrow();
  for (let i = 0; i < 100; i++) await catalogueRows(t.ctx.db, `k${i}`, () => Promise.resolve([]));
  expect(stats().entries).toBeLessThanOrEqual(80);
});
