// "Chicken biryani for two" in Delhi got two Chicken Kathi Rolls from "Biryani Express 93" on 2026-12-23.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { City, ProfileInput } from "@twiggy/contracts";
import { searchRestaurants } from "../../packages/commerce/src/index.ts";
import { splitRestaurant } from "../../packages/commerce/src/catalog/query.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const ROLL = "D2314"; // Chicken Kathi Roll from Biryani Express 93, Delhi
const search = (args: object) => ({ name: "search_restaurants", arguments: args });
const add = (dish_id: string, more: object = {}) => ({
  name: "add_to_cart",
  arguments: { dish_id, quantity: 1, mode: "set", ...more },
});
const preview = { name: "preview_order" };
const find = async (profile: Partial<ProfileInput>, input: object) => {
  const r = await searchRestaurants(t.ctx, await t.newUser(profile), { limit: 20, ...input });
  return { ...r, dishes: r.restaurants.flatMap((x) => x.dishes) };
};
const names = (dishes: { name: string }[]) => [...new Set(dishes.map((d) => d.name.replace(/\s*\(.*/, "")))];

describe("reading a restaurant's name", () => {
  const known = ["Biryani Express 93", "Chaat Hub 1", "Spice House 3", "Dosa Point 5"];
  it.each([
    ["chicken biryani", "chicken biryani", ""],
    ["biryani", "biryani", ""],
    ["express biryani", "express biryani", ""],
    ["chaat", "chaat", ""],
    ["Mysore Masala Dosa Chaat Hub 1", "Mysore Masala Dosa", "Chaat Hub 1"],
    ["chaat hub dosa", "dosa", "chaat hub"],
    ["chicken biryani express 93", "chicken", "biryani express 93"],
    ["Spice House 7", "Spice House 7", ""],
    ["", "", ""],
  ])("%j is the dish %j and the restaurant %j", (query, dish, restaurant) => {
    expect(splitRestaurant(query, known)).toEqual({ dish, restaurant });
  });
});

describe("search", () => {
  it.each<[City, string]>([
    ["Delhi", "chicken biryani"],
    ["Delhi", "biryani"],
    ["Pune", "chicken biryani"],
    ["Bengaluru", "paneer biryani"],
  ])("in %s, %j is not met by a restaurant that only has the word in its name", async (city, query) => {
    const r = await find({ city }, { query });
    expect(r.total).toBe(0);
    expect(r.no_match).toMatchObject({ reason: "NOT_IN_CITY" });
    expect(r.no_match!.message).toContain(`not available in ${city}`);
  });
  it.each(["dosa", "chaat", "biryani", "masala"])(
    "every dish found for %j has the word itself or as its cuisine",
    async (query) => {
      for (const city of ["Mumbai", "Chennai", "Bengaluru"] as const) {
        for (const r of (await find({ city }, { query })).restaurants) {
          for (const d of r.dishes) expect(`${d.name} ${r.cuisine}`.toLowerCase()).toContain(query);
        }
      }
    },
  );
  it("finds a restaurant by its full name, alone or with a dish", async () => {
    const alone = await find({}, { query: "chaat hub 1" });
    expect(alone.understood).toEqual({ dish: null, restaurant: "chaat hub 1" });
    expect(alone.restaurants.map((r) => r.id)).toEqual(["R001"]);
    const both = await find({}, { query: "dosa from Chaat Hub 1" });
    expect(both.understood).toEqual({ dish: "dosa", restaurant: "Chaat Hub 1" });
    expect(both.dishes.length).toBeGreaterThan(0);
    expect(both.dishes.every((d) => d.name.includes("Dosa"))).toBe(true);
  });
  it("suggests full names for one word of a restaurant's name, without returning its dishes", async () => {
    const r = await find({ city: "Bengaluru" }, { query: "sweet" });
    expect(r.total).toBe(0);
    expect(r.no_match!.message).toMatch(/full name: .*Sweet \w+ \d+/);
  });
});

describe("a name with the wrong cuisine", () => {
  it.each<[Partial<ProfileInput>, string, RegExp]>([
    [{ diet: "veg" }, "BLOCKED", /Chettinad Chicken.* does not fit a veg diet/],
    [{ city: "Delhi" }, "NOT_IN_CITY", /not available in Delhi/],
    [{}, "FILTERS", /is not Indian but South Indian/],
  ])("%j gets the real reason", async (profile, reason, message) => {
    const { no_match } = await find(profile, { query: "Chettinad Chicken", cuisine: "Indian" });
    expect(no_match).toMatchObject({ reason });
    expect(no_match!.message).toMatch(message);
  });
});

describe("alternatives", () => {
  const instead = async (profile: Partial<ProfileInput>, input: object) =>
    (await find(profile, input)).no_match!.alternatives;
  it("shares the most words with the dish, and each can be ordered now", async () => {
    const found = await instead({ city: "Delhi" }, { query: "chicken biryani", max_price: 400 });
    expect(found.length).toBeGreaterThan(0);
    for (const d of found) {
      expect(d.name).toContain("Chicken");
      expect(d.price).toBeLessThanOrEqual(400);
      expect(d.eta).not.toBeNull();
    }
    expect(names(found)).toHaveLength(found.length);
    const rice = await instead({ diet: "veg" }, { query: "egg fried rice" });
    expect(names(rice)).toEqual(["Schezwan Fried Rice"]);
  });
  it("keeps to the diet and allergies", async () => {
    const found = await instead(
      { city: "Delhi", diet: "veg", allergens: ["dairy"] },
      { query: "paneer biryani" },
    );
    expect(found).toEqual([]);
  });
  it.each<[Partial<ProfileInput>, string]>([
    [{ city: "Hyderabad" }, "dessert"],
    [{ city: "Delhi" }, "masala dosa"],
    [{ city: "Pune", diet: "veg" }, "veg dum biryani"],
    [{}, "pizza"],
  ])("%j has none for %j", async (profile, query) => {
    expect(await instead(profile, { query })).toEqual([]);
  });
});

describe("Genie", () => {
  it("does not repeat the real model's substitution", async () => {
    const c = await chat(
      t,
      [
        { calls: [search({ query: "chicken biryani", city: "Delhi" })] },
        { calls: [search({ query: "chicken kathi roll", city: "Delhi" })] },
        { calls: [add(ROLL, { quantity: 2 }), preview] },
        { text: "There is no chicken biryani in Delhi. Would you like a Chicken Kathi Roll instead?" },
        { calls: [add(ROLL, { quantity: 2 }), preview] },
      ],
      { city: "Delhi" },
    );
    const r = await c.say("chicken biryani for two");
    expect(r.outcome).toBe("replied");
    expect(JSON.stringify(r.results[2]!.result)).toContain("Chicken Kathi Roll");
    expect(JSON.stringify(r.results[2]!.result)).toContain("something else");
    expect((await c.cart()).items).toEqual([]);
    // After the user agrees, the same dish can be added.
    expect((await c.say("ok, the kathi roll")).outcome).toBe("awaiting_confirmation");
    expect((await c.cart()).items).toMatchObject([{ dish_id: ROLL, quantity: 2 }]);
  });
  it("names the reason and the closest dishes when the model only keeps searching", async () => {
    const c = await chat(
      t,
      Array.from({ length: 6 }, (_, i) => ({
        calls: [search({ query: "chicken biryani", max_price: 500 + i })],
      })),
      { city: "Delhi" },
    );
    const r = await c.say("chicken biryani for two");
    expect(r.reply).toMatch(/not available in Delhi.*closest dishes you can order:\n- .*Chicken.* from .*₹/s);
    expect(r.reply).not.toMatch(/- .*Biryani \(/);
    expect((await c.cart()).items).toEqual([]);
  });
  it("adds no substitute for a dish that does not exist, or that was found", async () => {
    const pizza = await chat(t, [
      { calls: [search({ query: "pizza" }), add("D0001")] },
      { text: "No pizza." },
    ]);
    const r = await pizza.say("a pizza please");
    expect(r.results[1]!.ok).toBe(false);
    const found = await chat(t, [
      { calls: [search({ query: "dosa" }), search({ query: "idli" }), add("D0005")] },
      { text: "Would you like a dosa?" },
    ]);
    expect((await found.say("a dosa please")).results.at(-1)!.ok).toBe(false);
    expect([(await pizza.cart()).items, (await found.cart()).items]).toEqual([[], []]);
  });
  it("still adds a second wish, a swapped dish and a dish named by its id", async () => {
    const both = await chat(t, [
      {
        calls: [
          search({ query: "dosa" }),
          search({ query: "medu vada" }),
          add("D0001"),
          add("D0007"),
          preview,
        ],
      },
    ]);
    expect((await both.say("a dosa and a vada from anywhere")).outcome).toBe("awaiting_confirmation");
    const byId = await chat(t, [{ calls: [search({ query: "dosa" }), add("D0007"), preview] }]);
    expect((await byId.say("not a dosa today D0007 please")).outcome).toBe("awaiting_confirmation");
  });
});
