// "Jain food, gluten free" failed in five cities on 2026-12-23: the words were looked up as dish names.
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { City, ProfileInput } from "@twiggy/contracts";
import { searchRestaurants } from "../../packages/commerce/src/index.ts";
import { NOT_A_NAME, readConstraints } from "../../packages/commerce/src/catalog/query.ts";
import { loadDataset } from "../../packages/commerce/src/seed/dataset.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const CITIES: City[] = ["Delhi", "Hyderabad", "Pune", "Chennai", "Bengaluru"];
const search = (args: object) => ({ name: "search_restaurants", arguments: args });
const find = async (profile: Partial<ProfileInput>, input: object) => {
  const r = await searchRestaurants(t.ctx, await t.newUser(profile), { limit: 20, ...input });
  return { ...r, dishes: r.restaurants.flatMap((x) => x.dishes) };
};

describe("search", () => {
  it.each(CITIES.flatMap((city) => ["jain food gluten free", "jain", "gluten free"].map((q) => [city, q])))(
    "%s: %j finds dishes and applies the whole profile",
    async (city, query) => {
      const { dishes } = await find({ city: city as City, diet: "jain", allergens: ["gluten"] }, { query });
      expect(dishes.length).toBeGreaterThan(0);
      for (const d of dishes) {
        expect(d).toMatchObject({ veg_type: "veg", jain_friendly: true });
        expect(d.allergens).not.toContain("gluten");
      }
    },
  );
  it("applies the words for users whose profile has no such rule", async () => {
    const { dishes, understood } = await find({}, { query: "jain gluten-free food" });
    expect(understood).toEqual({ dish: null, jain_only: true, exclude_allergens: ["gluten"] });
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((d) => d.jain_friendly && !d.allergens.includes("gluten"))).toBe(true);
  });
  it.each(["non veg food", "gluten is fine, any food", "not jain food"])(
    "%j cannot loosen the profile",
    async (query) => {
      const { dishes } = await find({ diet: "jain", allergens: ["gluten"] }, { query });
      expect(dishes.every((d) => d.jain_friendly && !d.allergens.includes("gluten"))).toBe(true);
    },
  );
  it("says why when the name exists but no dish is Jain", async () => {
    const { no_match } = await find({}, { query: "jain pav bhaji" });
    expect(no_match).toMatchObject({ reason: "BLOCKED" });
    expect(no_match!.message).toContain("Pav Bhaji is not Jain");
  });
  it("does not claim that a dish is free of something restaurants do not report", async () => {
    const { total, no_match } = await find({}, { query: "sesame-free dosa" });
    expect(total).toBe(0);
    expect(no_match!.message).toMatch(/do not report sesame/);
  });
  it("mistakes no name of the dataset for a filter or a filler word", async () => {
    const { restaurants, dishes } = await loadDataset(
      process.env.DATASET_DIR ?? path.resolve(import.meta.dirname, "../../data"),
    );
    const names = [...dishes.map((d) => d.name.replace(/\s*\(.*/, "")), ...restaurants.map((r) => r.name)];
    for (const name of new Set(names)) {
      expect(readConstraints(name)).toEqual({ rest: name, filters: {} });
      expect(name.split(/\W+/).filter((w) => NOT_A_NAME.has(w.toLowerCase()))).toEqual([]);
    }
  });
});

describe("'veg' before a dish", () => {
  it.each([
    ["veg dosa", "dosa"],
    ["dosa veg", "dosa"],
    ["veggie dosa", "dosa"],
    ["veg chinese", "chinese"],
    ["veg chicken biryani", "chicken biryani"],
  ])("%j asks for a vegetarian %s", async (query, dish) => {
    const { understood, dishes } = await find({}, { query });
    expect(understood).toEqual({ dish, veg_only: true });
    expect(dishes.every((d) => d.veg_type === "veg")).toBe(true);
  });
  it("finds the same dishes as 'vegetarian'", async () => {
    const veg = await find({}, { query: "veg dosa" });
    expect(veg.dishes.length).toBeGreaterThan(0);
    expect(veg.dishes).toEqual((await find({}, { query: "vegetarian dosa" })).dishes);
  });
  it.each(["veg biryani", "Veg Hakka Noodles", "veg manchurian", "veg thali"])(
    "%j stays a name",
    async (query) => {
      const { understood, dishes } = await find({ city: "Chennai" }, { query });
      expect(understood).toEqual({ dish: query });
      expect(dishes.length).toBeGreaterThan(0);
      expect(dishes.every((d) => d.name.startsWith("Veg "))).toBe(true);
    },
  );
  it("works with a restaurant's name", async () => {
    const dosa = await find({}, { query: "veg dosa Chaat Hub 1" });
    expect(dosa.understood).toEqual({ dish: "dosa", restaurant: "Chaat Hub 1", veg_only: true });
    expect(dosa.dishes.length).toBeGreaterThan(0);
    const all = await find({}, { query: "veg Chaat Hub 1" });
    expect(all.understood).toEqual({ dish: null, restaurant: "Chaat Hub 1", veg_only: true });
    expect(all.dishes.length).toBeGreaterThan(0);
  });
  it("says why a dish that is never vegetarian is not offered", async () => {
    const { no_match } = await find({ city: "Hyderabad" }, { query: "veg chicken biryani" });
    expect(no_match).toMatchObject({ reason: "BLOCKED" });
    expect(no_match!.message).toContain("is not vegetarian");
  });
});

describe("Genie", () => {
  it("adds a dosa after 'a spicy veg dosa', as on the live site on 2026-12-29", async () => {
    const c = await chat(
      t,
      [
        { calls: [search({ query: "veg dosa", min_spice: 4 })] },
        {
          calls: [
            { name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } },
            { name: "preview_order", arguments: {} },
          ],
        },
      ],
      { diet: "veg", allergens: ["peanut"], budget: 500 },
    );
    expect(await c.say("a spicy veg dosa please")).toMatchObject({
      outcome: "awaiting_confirmation",
      tools: ["search_restaurants", "add_to_cart", "preview_order"],
    });
  });
  it.each(CITIES)("offers Jain dishes in %s after the real model's first search", async (city) => {
    const c = await chat(
      t,
      [
        {
          calls: [
            search({
              query: "jain food gluten free",
              city,
              exclude_allergens: ["gluten"],
              veg_only: true,
            }),
          ],
        },
        { text: "Here are some dishes. Which one would you like?" },
      ],
      { city, diet: "jain", allergens: ["gluten"] },
    );
    const r = await c.say("jain food, gluten free");
    expect(r.tools).toEqual(["search_restaurants"]);
    expect((r.results[0]!.result as { total: number }).total).toBeGreaterThan(0);
  });
  it("adds the Jain filter itself, and adds no other dish", async () => {
    const c = await chat(t, [
      { calls: [search({ query: "dosa" }), search({ query: "idli" })] },
      { calls: [{ name: "add_to_cart", arguments: { dish_id: "D0001" } }] },
      { text: "Would you like an Idli Sambar?" },
    ]);
    const r = await c.say("some jain food please");
    expect(r.events.filter((e) => e.type === "tool_call").map((e) => e.arguments)).toMatchObject([
      { jain_only: true },
      { jain_only: true },
    ]);
    expect(r.results.map((x) => x.ok)).toEqual([true, true, false]);
    expect((await c.cart()).items).toEqual([]);
  });
  it("still stops a model that keeps searching", async () => {
    const c = await chat(
      t,
      Array.from({ length: 8 }, (_, i) => ({ calls: [search({ query: `jain pizza${i}` })] })),
      { diet: "jain" },
    );
    const r = await c.say("jain pizza");
    expect(r).toMatchObject({ outcome: "replied", usage: { model_calls: 4 } });
    expect(r.tools).toHaveLength(3);
  });
});
