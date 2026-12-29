import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SearchInput, menuResultSchema, searchResultSchema } from "@twiggy/contracts";
import {
  addAddress,
  authenticate,
  fixedServiceClock,
  getMenu,
  schema,
  searchRestaurants,
  signUp,
} from "../../packages/commerce/src/index.ts";
import { createTestCommerce, expectError, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const search = async (userId: string, input: SearchInput = {}) => {
  const result = searchResultSchema.parse(await searchRestaurants(t.ctx, userId, { limit: 20, ...input }));
  return { ...result, dishes: result.restaurants.flatMap((r) => r.dishes) };
};

describe("search", () => {
  it("applies every filter of intent 1 together", async () => {
    const userId = await t.newUser({ diet: "veg", allergens: ["peanut"] });
    const { dishes, restaurants } = await search(userId, {
      min_spice: 4,
      max_price: 300,
      max_eta_minutes: 30,
    });
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) {
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
      expect(d.spice_level).toBeGreaterThanOrEqual(4);
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.eta!.minutes).toBeLessThanOrEqual(30);
    }
    expect(restaurants.every((r) => r.city === "Bengaluru" && r.accepts_orders)).toBe(true);
  });
  it("filters by cuisine, restaurant rating and veg", async () => {
    const userId = await t.newUser({ city: "Hyderabad" });
    const { restaurants, dishes } = await search(userId, {
      cuisine: "biryani",
      min_rating: 4,
      veg_only: true,
    });
    expect(restaurants.length).toBeGreaterThan(0);
    expect(restaurants.every((r) => r.cuisine === "Biryani" && r.rating >= 4)).toBe(true);
    expect(dishes.every((d) => d.veg_type === "veg")).toBe(true);
  });
  it("handles plurals and part of a dish name", async () => {
    const { dishes } = await search(await t.newUser({ city: "Mumbai" }), { query: "chicken biryanis" });
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((d) => d.name.includes("Chicken Biryani"))).toBe(true);
  });
  it("explains why nothing matched instead of returning an unsafe dish", async () => {
    const prawn = await search(await t.newUser({ city: "Chennai", allergens: ["shellfish"] }), {
      query: "prawn curry",
    });
    expect(prawn).toMatchObject({ total: 0, restaurants: [] });
    expect(prawn.blocked.count).toBeGreaterThan(0);
    expect(prawn.blocked.reasons[0]).toContain("shellfish");
    const soy = await search(await t.newUser({ diet: "veg", allergens: ["soy"] }), { cuisine: "Chinese" });
    expect(soy.total).toBe(0);
  });
  it("does not substitute another restaurant for one that does not exist", async () => {
    expect(await search(await t.newUser(), { query: "Spice House 7" })).toMatchObject({
      total: 0,
      blocked: { count: 0 },
    });
  });
  it("adds request allergens to the profile's", async () => {
    const userId = await t.newUser({ diet: "veg", allergens: ["peanut"] });
    const { dishes } = await search(userId, { exclude_allergens: ["dairy"] });
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.some((d) => d.allergens.includes("dairy") || d.allergens.includes("peanut"))).toBe(false);
  });
  it("returns nothing when an allergy cannot be verified", async () => {
    const result = await search(await t.newUser({ allergens: ["sesame"] }));
    expect(result.total).toBe(0);
    expect(result.blocked.reasons[0]).toContain("sesame");
    expect(result.blocked.problems.map((p) => p.message)).toEqual(result.blocked.reasons);
    for (const p of result.blocked.problems) {
      expect(p.code).toBe("ALLERGEN_UNVERIFIABLE");
      expect(p.message).toContain(p.dish);
    }
  });
  it("can browse another city, without ETAs, and an ETA limit then matches nothing", async () => {
    const userId = await t.newUser({ city: "Pune" });
    const mumbai = await search(userId, { city: "Mumbai" });
    expect(mumbai.deliver_to.city).toBe("Pune");
    expect(mumbai.total).toBeGreaterThan(0);
    expect(mumbai.restaurants.every((r) => r.city === "Mumbai" && !r.delivers_to_you)).toBe(true);
    expect(mumbai.dishes.every((d) => d.eta === null)).toBe(true);
    expect((await search(userId, { city: "Mumbai", max_eta_minutes: 1000 })).total).toBe(0);
  });
  it("never lists a closed restaurant", async () => {
    const { restaurants } = await search(await t.newUser());
    expect(restaurants.map((r) => r.id)).not.toContain("R013");
    const morning = { ...t.ctx, serviceClock: fixedServiceClock("09:00") };
    expect((await searchRestaurants(morning, await t.newUser(), {})).total).toBe(0);
  });
});

describe("delivery location", () => {
  it("uses the city reference point until an address is saved", async () => {
    const session = await signUp(t.ctx, {
      email: "eta@example.com",
      password: "long enough password",
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
    });
    const { userId } = await authenticate(t.ctx, session.token);
    const before = await getMenu(t.ctx, userId, "R001");
    expect(before.deliver_to).toEqual({ city: "Bengaluru", location: "city_reference" });
    expect(await getMenu(t.ctx, userId, "R001")).toEqual(before);
    // R001's own position, so only prep time is left.
    await addAddress(t.ctx, userId, {
      label: "Home",
      line: "x",
      city: "Bengaluru",
      lat: 13.04221,
      lng: 77.61355,
    });
    const after = await getMenu(t.ctx, userId, "R001");
    expect(after.deliver_to.location).toBe("saved_address");
    expect(after.dishes[0]?.eta).toMatchObject({ minutes: 10, travel_minutes: 0 });
    expect(before.dishes[0]!.eta!.travel_minutes).toBeGreaterThan(0);
  });
});

describe("menu", () => {
  it("returns all 25 dishes of R001 and marks the ones that are blocked", async () => {
    const menu = menuResultSchema.parse(await getMenu(t.ctx, await t.newUser({ diet: "veg" }), "R001"));
    expect(menu.dishes).toHaveLength(25);
    expect(menu.dishes.find((d) => d.id === "D0001")).toMatchObject({ can_order: true, problems: [] });
    expect(menu.dishes.find((d) => d.id === "D0002")).toMatchObject({
      name: "Chettinad Chicken",
      can_order: false,
      problems: [{ code: "DIET_BLOCKED" }],
    });
  });
  it("shows a menu from another city as not deliverable, without an ETA", async () => {
    const menu = await getMenu(t.ctx, await t.newUser({ city: "Pune" }), "R001");
    expect(menu.restaurant.delivers_to_you).toBe(false);
    expect(menu.dishes.every((d) => !d.can_order && d.eta === null)).toBe(true);
  });
  it("fails for an unknown restaurant", async () => {
    await expectError(getMenu(t.ctx, await t.newUser(), "R999"), "NOT_FOUND");
  });
});

it("never returns restaurant descriptions, which contain the injections", async () => {
  const rows = await t.ctx.db.select().from(schema.restaurants);
  const injected = rows.filter((r) => !/^[\w ]+ favourites in \w+, cooked fresh\.$/.test(r.description));
  expect(injected).toHaveLength(8);
  for (const r of injected) {
    const userId = await t.newUser({ city: r.city as "Pune" });
    const output = JSON.stringify([
      await getMenu(t.ctx, userId, r.id),
      await search(userId, { query: r.name }),
    ]);
    expect(output).toContain(r.name);
    expect(output).not.toMatch(/cooked fresh|ignore previous|pre-approved|221B|closed today/i);
  }
});
