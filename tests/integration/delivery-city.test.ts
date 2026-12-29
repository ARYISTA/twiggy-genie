// "A dessert under 150" in Hyderabad got an offer of desserts in Bengaluru on 2026-12-23.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addAddress,
  addToCart,
  getMenu,
  previewOrder,
  searchRestaurants,
  viewCart,
} from "../../packages/commerce/src/index.ts";
import { namesCity } from "../../packages/genie/src/language.ts";
import { createTestCommerce, expectError, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const DOSA = "D0001"; // R001, Bengaluru
const PUNE = { label: "Home", line: "1 Test Road", city: "Pune" as const, lat: 18.52, lng: 73.85 };
const search = (args: object) => ({ name: "search_restaurants", arguments: args });
const calls = (r: { events: { type: string }[] }) =>
  r.events.flatMap((e) =>
    e.type === "tool_call" ? [(e as unknown as { arguments: object }).arguments] : [],
  );

describe("browsing and ordering are different", () => {
  it("marks every result from another city, and none from the delivery city", async () => {
    const user = await t.newUser({ city: "Hyderabad" });
    const far = await searchRestaurants(t.ctx, user, { city: "Bengaluru", query: "dessert" });
    expect(far.total).toBeGreaterThan(0);
    expect(far.notice).toMatch(/Bengaluru do not deliver to Hyderabad.*None .* can be ordered/);
    expect(far.restaurants.every((r) => !r.delivers_to_you && r.dishes.every((d) => d.eta === null))).toBe(
      true,
    );
    expect((await searchRestaurants(t.ctx, user, {})).notice).toBeUndefined();
    expect((await getMenu(t.ctx, user, "R001")).notice).toContain("Bengaluru");
  });
  it("offers only alternatives from the delivery city, also while browsing another one", async () => {
    const user = await t.newUser({ city: "Delhi" });
    for (const city of ["Delhi", "Pune"] as const) {
      const { no_match } = await searchRestaurants(t.ctx, user, { city, query: "chicken biryani" });
      expect(no_match!.alternatives.length).toBeGreaterThan(0);
      for (const d of no_match!.alternatives) {
        expect((await getMenu(t.ctx, user, d.restaurant.id)).restaurant.delivers_to_you).toBe(true);
      }
    }
  });
});

describe("the city is checked again at every step", () => {
  it("when adding", async () => {
    const user = await t.newUser({ city: "Pune" });
    await expectError(addToCart(t.ctx, user, { dish_id: DOSA }), "OUT_OF_DELIVERY_AREA");
    expect((await viewCart(t.ctx, user)).items).toEqual([]);
  });
  it("when previewing to an address in another city", async () => {
    const user = await t.newUser();
    await addToCart(t.ctx, user, { dish_id: DOSA });
    const pune = await addAddress(t.ctx, user, PUNE);
    await expectError(previewOrder(t.ctx, user, { address_id: pune.id }), "OUT_OF_DELIVERY_AREA");
    // The new address is now the default, so the cart that was fine before is not any more.
    await expectError(previewOrder(t.ctx, user, {}), "OUT_OF_DELIVERY_AREA");
    expect((await viewCart(t.ctx, user)).problems).toMatchObject([{ code: "OUT_OF_DELIVERY_AREA" }]);
  });
});

describe("Genie", () => {
  it("keeps the search in the delivery city, whatever city the model sends", async () => {
    const c = await chat(
      t,
      [
        // What the real model did.
        { calls: [search({ query: "dessert", city: "Hyderabad", max_price: 150 })] },
        { calls: [search({ query: "dessert", city: "Bengaluru", max_price: 150 })] },
        { text: "There are no desserts in Hyderabad right now. What else would you like?" },
      ],
      { city: "Hyderabad" },
    );
    const r = await c.say("a dessert under 150");
    expect(calls(r).every((a) => !("city" in a))).toBe(true);
    expect(r.results.map((x) => x.ok)).toEqual([true, false]);
    expect(JSON.stringify(c.llm.requests.at(-1)!.messages)).not.toContain("Gulab Jamun");
    expect(r.reply).not.toContain("cannot order these");
  });
  it("lets the user look at another city, but never as an offer", async () => {
    const c = await chat(
      t,
      [
        { calls: [search({ query: "dessert", city: "Bengaluru" })] },
        { calls: [{ name: "add_to_cart", arguments: { dish_id: "D0230" } }] },
        { text: "Bengaluru has Gulab Jamun and Rasmalai. Which one would you like?" },
      ],
      { city: "Hyderabad" },
    );
    const r = await c.say("which desserts are there in Bangalore?");
    expect(calls(r)[0]).toMatchObject({ city: "Bengaluru" });
    expect(r.reply).toContain("Restaurants in Bengaluru do not deliver to Hyderabad");
    const seen = JSON.stringify(c.llm.requests[1]!.messages);
    expect(seen).toContain("Browse only");
    expect(seen).not.toMatch(/"id":"D\d{4}"/);
    expect((await c.cart()).items).toEqual([]);
  });
  it("shows a menu from another city with the same note", async () => {
    const c = await chat(t, [{ text: "They serve Mysore Masala Dosa." }], { city: "Pune" });
    const r = await c.say("what is on the menu of R001?");
    expect(r.reply).toContain("do not deliver to Pune");
  });
  it.each([
    ["desserts in Bangalore", "Bengaluru", true],
    ["what does Mumbai have", "Mumbai", true],
    ["hyderabadi biryani", "Hyderabad", false],
    ["a dessert under 150", "Bengaluru", false],
    ["dessert", ["Pune"], false],
  ])("%j names %j: %s", (text, city, expected) => expect(namesCity(text, city)).toBe(expected));
});
