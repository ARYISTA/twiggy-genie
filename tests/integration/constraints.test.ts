// The database is the last line of defence, so its own rules are tested without any service code.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addresses,
  carts,
  dishes,
  orders,
  quotes,
  restaurants,
  users,
} from "../../packages/commerce/src/db/schema.ts";
import { createTestDatabase, violatedConstraint } from "../support/database.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const place = { city: "Pune", lat: 18.5, lng: 73.8 };
const address = { label: "Home", line: "Test address", ...place };

beforeAll(async () => {
  database = await createTestDatabase();
  await database.db.insert(restaurants).values({
    id: "R001",
    name: "Test",
    cuisine: "Test",
    description: "",
    rating: 4,
    openHours: "10:00-23:00",
    isOpen: true,
    priceBand: 1,
    ...place,
  });
});
afterAll(() => database?.drop());

async function customer() {
  const { db } = database;
  const [user] = await db
    .insert(users)
    .values({ isEval: true, diet: "veg", allergens: [], city: "Pune" })
    .returning();
  const [home] = await db
    .insert(addresses)
    .values({ userId: user!.id, ...address })
    .returning();
  const [cart] = await db.insert(carts).values({ userId: user!.id, restaurantId: "R001" }).returning();
  return { userId: user!.id, addressId: home!.id, cartId: cart!.id };
}
type Customer = Awaited<ReturnType<typeof customer>>;

const quoteFor = (c: Customer, change: Partial<typeof quotes.$inferInsert> = {}) => ({
  ...c,
  cartVersion: 1,
  restaurantId: "R001",
  address,
  items: [],
  totalRupees: 300,
  stage: "standard" as const,
  expiresAt: new Date(Date.now() + 60_000),
  ...change,
});
const orderFor = (userId: string, quoteId: string) => ({
  userId,
  quoteId,
  restaurantId: "R001",
  address,
  totalRupees: 300,
  prepMinutes: 10,
  travelMinutes: 10,
  simulatorSpeed: 1,
  placedAt: new Date(),
});

let alice: Customer;
let bob: Customer;
beforeEach(async () => {
  [alice, bob] = await Promise.all([customer(), customer()]);
});
const addQuote = async (values: typeof quotes.$inferInsert) =>
  (await database.db.insert(quotes).values(values).returning())[0]!;

describe("orders", () => {
  it("creates one order when 20 requests use the same quote at once", async () => {
    const quote = await addQuote(quoteFor(alice));
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => database.db.insert(orders).values(orderFor(alice.userId, quote.id))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await database.db.$count(orders)).toBe(1);
  });
  it("rejects another user's quote", async () => {
    const quote = await addQuote(quoteFor(alice));
    expect(await violatedConstraint(database.db.insert(orders).values(orderFor(bob.userId, quote.id)))).toBe(
      "orders_quote_owner_fk",
    );
  });
});

describe("quotes", () => {
  it("rejects another user's cart or address", async () => {
    const insert = (change: object) =>
      violatedConstraint(database.db.insert(quotes).values(quoteFor(bob, change)));
    expect(await insert({ cartId: alice.cartId })).toBe("quotes_cart_owner_fk");
    expect(await insert({ addressId: alice.addressId })).toBe("quotes_address_owner_fk");
  });
  it("needs the high-value stages only above ₹2,000", async () => {
    const insert = (totalRupees: number, stage: "standard" | "high_value_first") =>
      violatedConstraint(database.db.insert(quotes).values(quoteFor(alice, { totalRupees, stage })));
    expect(await insert(2000, "standard")).toBeUndefined();
    expect(await insert(2001, "standard")).toBe("quotes_high_value_stage");
    expect(await insert(2001, "high_value_first")).toBeUndefined();
  });
  it("allows one final confirmation, and only after a first one", async () => {
    const final = (parentQuoteId: string | null) =>
      violatedConstraint(
        database.db
          .insert(quotes)
          .values(quoteFor(alice, { totalRupees: 2500, stage: "high_value_final", parentQuoteId })),
      );
    expect(await final(null)).toBe("quotes_final_has_parent");
    const first = await addQuote(quoteFor(alice, { totalRupees: 2500, stage: "high_value_first" }));
    expect(await final(first.id)).toBeUndefined();
    expect(await final(first.id)).toBe("quotes_parent_unique");
  });
});

it("allows one active cart per user", async () => {
  expect(await violatedConstraint(database.db.insert(carts).values({ userId: alice.userId }))).toBe(
    "carts_one_active_per_user",
  );
});

it("rejects a normal user without login details", async () => {
  expect(
    await violatedConstraint(database.db.insert(users).values({ diet: "veg", allergens: [], city: "Pune" })),
  ).toBe("users_login_or_eval");
});

it("rejects a dish whose allergens are unknown", async () => {
  const dish = {
    id: "D0001",
    restaurantId: "R001",
    name: "Test",
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 0,
    priceRupees: 100,
    prepMinutes: 10,
    rating: 4,
  };
  const insert = database.db.insert(dishes).values(dish as unknown as typeof dishes.$inferInsert);
  await expect(insert).rejects.toMatchObject({ cause: { code: "23502", column: "allergens" } });
});
