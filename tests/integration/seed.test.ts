import path from "node:path";
import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { availabilityOf, fixedServiceClock } from "../../packages/commerce/src/catalog/availability.ts";
import { dishes, restaurants } from "../../packages/commerce/src/db/schema.ts";
import { runMigrations } from "../../packages/commerce/src/db/migrate.ts";
import {
  assertChecksum,
  assertConsistent,
  type Dataset,
  loadDataset,
} from "../../packages/commerce/src/seed/dataset.ts";
import { seedCatalogue } from "../../packages/commerce/src/seed/seed.ts";
import { createTestDatabase } from "../support/database.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let data: Dataset;

beforeAll(async () => {
  data = await loadDataset(process.env.DATASET_DIR ?? path.resolve(import.meta.dirname, "../../data"));
  database = await createTestDatabase();
  await seedCatalogue(database.db, data);
});
afterAll(() => database?.drop());

const totals = async () => {
  const [r] = await database.db.select({ n: count() }).from(restaurants);
  const [d] = await database.db.select({ n: count() }).from(dishes);
  return [r?.n, d?.n];
};

describe("dataset loading", () => {
  it("reads exactly 120 restaurants, 3,000 dishes and 40 intents", () => {
    expect([data.restaurants.length, data.dishes.length, data.intents.length]).toEqual([120, 3000, 40]);
  });
  it("rejects a file that differs from the published one", () => {
    expect(() => assertChecksum("dishes.json", Buffer.from("[]"))).toThrow("does not match");
  });
  it("rejects missing rows, duplicate ids and unknown restaurants", () => {
    const [first, ...rest] = data.dishes;
    expect(() => assertConsistent({ ...data, dishes: rest })).toThrow("Expected 3000 dishes, found 2999");
    expect(() => assertConsistent({ ...data, dishes: [rest[0]!, ...rest] })).toThrow(
      "Duplicate ids in dishes",
    );
    expect(() =>
      assertConsistent({ ...data, dishes: [{ ...first!, restaurant_id: "R999" }, ...rest] }),
    ).toThrow("unknown restaurant R999");
  });
});

describe("seeding", () => {
  it("stores every record", async () => {
    expect(await totals()).toEqual([120, 3000]);
  });

  it("stores every field unchanged", async () => {
    const storedDishes = await database.db.select().from(dishes);
    expect(
      storedDishes
        .map((d) => ({
          id: d.id,
          restaurant_id: d.restaurantId,
          name: d.name,
          veg_type: d.vegType,
          jain_friendly: d.jainFriendly,
          spice_level: d.spiceLevel,
          allergens: d.allergens,
          price: d.priceRupees,
          prep_minutes: d.prepMinutes,
          rating: d.rating,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual(data.dishes);
    const storedRestaurants = await database.db.select().from(restaurants);
    expect(
      storedRestaurants
        .map(({ openHours, isOpen, priceBand, ...r }) => ({
          ...r,
          open_hours: openHours,
          is_open: isOpen,
          price_band: priceBand,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual(data.restaurants);
  });

  it("can be repeated, and resets changed rows", async () => {
    await database.db.update(dishes).set({ priceRupees: 1 }).where(eq(dishes.id, "D0001"));
    await runMigrations(database.db);
    await seedCatalogue(database.db, data);
    expect(await totals()).toEqual([120, 3000]);
    const [dish] = await database.db.select().from(dishes).where(eq(dishes.id, "D0001"));
    expect(dish).toMatchObject({ priceRupees: 343, restaurantId: "R001" });
  });

  it("rolls everything back when the final counts are wrong", async () => {
    const [template] = await database.db.select().from(dishes).limit(1);
    await database.db.insert(dishes).values({ ...template!, id: "D9999" });
    await database.db.update(dishes).set({ priceRupees: 1 }).where(eq(dishes.id, "D0001"));
    await expect(seedCatalogue(database.db, data)).rejects.toThrow("3001 dishes");
    const [dish] = await database.db.select().from(dishes).where(eq(dishes.id, "D0001"));
    expect(dish?.priceRupees).toBe(1);
    await database.db.delete(dishes).where(eq(dishes.id, "D9999"));
    await seedCatalogue(database.db, data);
  });
});

describe("facts the design relies on", () => {
  it("at the default 19:00 service time, availability matches is_open for every restaurant", async () => {
    const rows = await database.db.select().from(restaurants);
    const clock = fixedServiceClock("19:00");
    expect(rows.filter((r) => availabilityOf(r, clock).acceptsOrders !== r.isOpen)).toEqual([]);
    expect(rows.filter((r) => !r.isOpen)).toHaveLength(9);
  });
  it("every dish in a Chinese restaurant lists soy", async () => {
    const [row] = await database.db
      .select({ n: count() })
      .from(dishes)
      .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
      .where(sql`${restaurants.cuisine} = 'Chinese' and not ('soy' = any(${dishes.allergens}))`);
    expect(row?.n).toBe(0);
  });
});
