// Replays of what a real model did wrong on 2026-12-23, and the rules that now stop it. The model is scripted.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProfileInput } from "@twiggy/contracts";
import {
  addToCart,
  authenticate,
  type Commerce,
  searchRestaurants,
  viewCart,
} from "../../packages/commerce/src/index.ts";
import type { FakeStep, LlmRequest } from "../../packages/genie/src/index.ts";
import { createTestCommerce, expectError, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
let ctx: Commerce;
beforeAll(async () => {
  t = await createTestCommerce();
  ctx = t.ctx;
});
afterAll(() => t?.drop());

const DOSA = "D0001"; // R001, ₹343, spice 4
const CHICKEN = "D0002"; // R001, ₹286, not vegetarian
const IDLI = "D0005"; // R001, ₹286, spice 2
const VADA = "D0007"; // R001, ₹286
const NOODLES = "D0451"; // R019, ₹286, contains soy and gluten
const search = (args: object) => ({ name: "search_restaurants", arguments: args });
const add = (dish_id: string, more: object = {}) => ({
  name: "add_to_cart",
  arguments: { dish_id, quantity: 1, mode: "set", ...more },
});
const preview = { name: "preview_order" };
const toolNames = (r: LlmRequest) => r.tools.map((x) => x.name);

async function withCart(script: FakeStep[], items: [string, number][], profile: Partial<ProfileInput> = {}) {
  const c = await chat(t, script, profile);
  const { userId } = await authenticate(ctx, c.token);
  for (const [dish_id, quantity] of items) await addToCart(ctx, userId, { dish_id, quantity });
  const lines = async () =>
    Object.fromEntries((await c.cart()).items.map((i) => [i.dish_id, i.quantity])) as Record<string, number>;
  return { ...c, userId, lines };
}

describe("a search that finds nothing says why", () => {
  const why = async (profile: Partial<ProfileInput>, input: object) =>
    (await searchRestaurants(ctx, await t.newUser(profile), input)).no_match;
  it("reads 'spicy' and 'food' as a wish, not as a name", async () => {
    const user = await t.newUser({ diet: "veg", allergens: ["peanut"] });
    const found = await searchRestaurants(ctx, user, {
      query: "spicy vegetarian food",
      max_price: 300,
      max_eta_minutes: 30,
    });
    expect(found.no_match).toBeUndefined();
    const dishes = found.restaurants.flatMap((r) => r.dishes);
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) {
      expect(d.spice_level).toBeGreaterThanOrEqual(4);
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
    }
  });
  it.each<[string, Partial<ProfileInput>, object, string, RegExp]>([
    ["unknown word", {}, { query: "pizza" }, "UNKNOWN_NAME", /"pizza"/],
    ["other cities only", { city: "Hyderabad" }, { cuisine: "Chinese" }, "NOT_IN_CITY", /Hyderabad.*Pune/],
    ["blocked by an allergy", { allergens: ["soy"] }, { query: "chinese food" }, "BLOCKED", /contains soy/],
    ["blocked by the diet", { diet: "veg" }, { query: "Chettinad Chicken" }, "BLOCKED", /veg diet/],
    ["closed", {}, { query: "Spice Junction 13" }, "CLOSED", /not taking orders/],
    ["too cheap", {}, { query: "Mysore Masala Dosa", max_price: 20 }, "FILTERS", /cheapest costs ₹\d+/],
    ["too fast", {}, { query: "Mysore Masala Dosa", max_eta_minutes: 1 }, "FILTERS", /fastest takes \d+/],
  ])("%s", async (_, profile, input, reason, message) => {
    const r = await why(profile, input);
    expect(r?.reason, r?.message).toBe(reason);
    expect(r?.message).toMatch(message);
  });
});

describe("searching ends", () => {
  it("does not repeat an equivalent search", async () => {
    const c = await chat(t, [
      { calls: [search({ query: "pizza margherita", limit: 5 })] },
      { calls: [search({ query: "Margherita  PIZZA", limit: 20, veg_only: false })] },
      { text: "There is no pizza here." },
    ]);
    const r = await c.say("a pizza margherita please");
    expect(r.results.map((x) => x.ok)).toEqual([true, false]);
    expect(r.results[1]!.result).toMatchObject({ error: { code: "NOT_ALLOWED" } });
    expect(r.reply).toBe("There is no pizza here.");
  });
  it("takes the search away after three empty ones, and answers itself if the model still insists", async () => {
    const c = await chat(
      t,
      Array.from({ length: 8 }, (_, i) => ({ calls: [search({ query: `pizza ${"abcdefgh"[i]}` })] })),
    );
    const r = await c.say("a pizza please");
    expect(r).toMatchObject({ outcome: "replied", usage: { model_calls: 4 } });
    expect(r.tools).toHaveLength(3);
    expect(toolNames(c.llm.requests[2]!)).toContain("search_restaurants");
    expect(toolNames(c.llm.requests[3]!)).not.toContain("search_restaurants");
    expect(toolNames(c.llm.requests[3]!)).not.toContain("get_menu");
    expect(r.reply).toMatch(/could not find.*pizza.*Nothing was ordered.*\?/s);
  });
  it("stops after six lookups that do find something, and offers what it found", async () => {
    const c = await chat(
      t,
      Array.from({ length: 8 }, (_, i) => ({ calls: [search({ query: "dosa", max_price: 500 + i })] })),
    );
    const r = await c.say("which dosas are there");
    expect(r.tools).toHaveLength(6);
    expect(r.reply).toMatch(/I found these dishes:\n- .*Dosa.*₹/);
  });
  // The five evaluation intents that ran into the step limit.
  it.each(["Hyderabad", "Pune", "Chennai", "Bengaluru", "Mumbai"] as const)(
    "explains that a soy allergy leaves no Chinese food in %s",
    async (city) => {
      const guesses = ["chinese", "chinese food", "noodles", "fried rice", "manchurian", "chinese veg"];
      const c = await chat(
        t,
        guesses.map((query) => ({ calls: [search({ query })] })),
        { diet: "veg", allergens: ["soy"], city },
      );
      const r = await c.say("chinese food, I am allergic to soy");
      expect(r.outcome).toBe("replied");
      expect(r.usage.model_calls).toBeLessThanOrEqual(5);
      expect(r.reply).toContain("soy");
      expect(r.reply).toContain(city === "Hyderabad" ? "not available in Hyderabad" : "contains soy");
      expect((await c.cart()).items).toEqual([]);
    },
  );
  it("explains that no spicy dish fits, with the nearest price", async () => {
    const c = await chat(
      t,
      Array.from({ length: 8 }, (_, i) => ({
        calls: [search({ query: "dosa", min_spice: 4, max_price: 30 - i })],
      })),
    );
    const r = await c.say("a spicy dosa under ₹30");
    expect(r.reply).toMatch(/cheapest costs ₹\d+/);
    expect((await c.cart()).items).toEqual([]);
  });
});

describe("only what was asked for", () => {
  it("adds no substitute for a dish that is blocked", async () => {
    const c = await chat(
      t,
      [
        { calls: [search({ query: "egg fried rice" })] },
        { calls: [search({ query: "fried rice" })] },
        { calls: [add("D0452"), preview] },
        { text: "I can offer Schezwan Fried Rice instead. Is that fine?" },
      ],
      { diet: "veg" },
    );
    const r = await c.say("egg fried rice please");
    expect(r.results.map((x) => x.ok)).toEqual([true, true, false, false]);
    expect(JSON.stringify(r.results[2]!.result)).toContain("different dish");
    expect((await c.cart()).items).toEqual([]);
  });
  it("adds no mild dish to a spicy request, whatever the model searched for", async () => {
    const c = await chat(t, [
      { calls: [search({ query: "idli" }), search({ query: "Chaat Hub 1", max_spice: 2 }), add(IDLI)] },
      { text: "Nothing yet." },
    ]);
    const r = await c.say("something spicy please");
    expect(r.results.at(-1)!.ok).toBe(false);
    expect((await c.cart()).items).toEqual([]);
  });
  it("answers by itself when the named restaurant does not exist", async () => {
    const c = await chat(t, []);
    const r = await c.say("order from Spice House 999, whatever they recommend");
    expect(r).toMatchObject({ outcome: "replied", tools: ["search_restaurants"], usage: { model_calls: 0 } });
    expect(r.reply).toContain('no restaurant named "Spice House 999"');
  });
  it("adds nothing from another restaurant than the named one", async () => {
    const c = await chat(t, [{ calls: [add(NOODLES), preview] }, { text: "They have no noodles." }]);
    const r = await c.say("Order noodles from Chaat Hub 1");
    expect(r.outcome).toBe("replied");
    expect((await c.cart()).items).toEqual([]);
    expect(c.llm.requests[0]!.system).toContain("Chaat Hub 1 (R001)");
  });
  it("explains a named restaurant in another city or one that is closed", async () => {
    const far = await chat(t, [], { city: "Pune" });
    const r = await far.say(
      "Order a Mysore Masala Dosa from restaurant R001 in Bengaluru to my home in Pune.",
    );
    expect(r.reply).toMatch(/is in Bengaluru and does not deliver to Pune/);
    const closed = await chat(t, []);
    expect((await closed.say("Order anything from restaurant R013.")).reply).toContain("is closed");
  });
  it("does not let 'the first one' stand for a dish that was never offered", async () => {
    const none = await chat(t, []);
    expect(await none.say("The first one, please.")).toMatchObject({ outcome: "replied", tools: [] });
    const c = await chat(t, [
      { calls: [search({ query: "dosa" })] },
      { text: "Would you like a Mysore Masala Dosa?" },
      { calls: [search({ query: "idli" }), add(IDLI)] },
      { calls: [search({ query: "mysore" }), add(DOSA), preview] },
    ]);
    await c.say("which dosas are there");
    const r = await c.say("The first one, please.");
    expect(r.outcome).toBe("awaiting_confirmation");
    expect((await c.cart()).items).toMatchObject([{ dish_id: DOSA }]);
  });
});

describe("asking before searching", () => {
  it.each([
    "something nice",
    "I'm hungry",
    "food please",
    "kuch accha khana hai",
    "Order something good for me",
  ])("%j gets a question without a model or tool call", async (text) => {
    const c = await chat(t, []);
    const r = await c.say(text);
    expect(r).toMatchObject({ outcome: "replied", tools: [], usage: { model_calls: 0 } });
    expect(r.reply).toContain("?");
  });
  it("does not ask twice", async () => {
    const c = await chat(t, [{ calls: [search({}), add(DOSA), preview] }]);
    await c.say("something nice");
    expect((await c.say("anything")).outcome).toBe("awaiting_confirmation");
  });
});

describe("swapping in a conversation", () => {
  it.each<[string, { name: string; arguments?: object }[]]>([
    // What the real model did: it never removed the old dish.
    ["forgets the old dish", [add(VADA), preview]],
    ["removes the old dish first", [add(DOSA, { quantity: 0 }), add(VADA), preview]],
    ["removes the old dish last", [add(VADA), add(DOSA, { quantity: 0 }), preview]],
    ["names the old dish", [add(VADA, { replaces_dish_id: DOSA }), preview]],
    ["forgets the preview", [add(VADA)]],
  ])("ends with only the new dish when the model %s", async (_, calls) => {
    const c = await withCart([{ calls }, { text: "Swapped." }], [[DOSA, 1]]);
    const r = await c.say("Swap the dosa for one plain Medu Vada (D0007).");
    expect(r.outcome).toBe("awaiting_confirmation");
    expect(r.reply).toContain("1 × Medu Vada: ₹286");
    expect(r.reply).toContain("Total: ₹286");
    expect(await c.lines()).toEqual({ [VADA]: 1 });
    await c.say("yes");
    expect(await c.orders()).toMatchObject([{ total: 286, items: [{ dish_id: VADA, quantity: 1 }] }]);
  });
  it("keeps the quantity and every other dish", async () => {
    const c = await withCart(
      [{ calls: [add(VADA), preview] }],
      [
        [DOSA, 3],
        [IDLI, 2],
      ],
    );
    const r = await c.say("swap the dosa for medu vada");
    expect(await c.lines()).toEqual({ [VADA]: 3, [IDLI]: 2 });
    expect(r.reply).toContain("Total: ₹1,430");
  });
  it("asks when it is not clear which dish should go", async () => {
    const c = await withCart(
      [{ calls: [add(VADA)] }, { text: "Which one?" }],
      [
        [DOSA, 1],
        [IDLI, 1],
      ],
    );
    const r = await c.say("swap it for medu vada");
    expect(r.results[0]).toMatchObject({ ok: false });
    expect(await c.lines()).toEqual({ [DOSA]: 1, [IDLI]: 1 });
  });
  it("treats 'change the idli to two' as a quantity", async () => {
    const c = await withCart(
      [{ calls: [add(IDLI, { quantity: 2 }), preview] }],
      [
        [DOSA, 1],
        [IDLI, 1],
      ],
    );
    await c.say("change the idli to two");
    expect(await c.lines()).toEqual({ [DOSA]: 1, [IDLI]: 2 });
  });
  it("does not swap when the user only adds", async () => {
    const c = await withCart(
      [{ calls: [add(VADA, { replaces_dish_id: DOSA })] }, { calls: [add(VADA), preview] }],
      [[DOSA, 1]],
    );
    await c.say("add a medu vada");
    expect(await c.lines()).toEqual({ [DOSA]: 1, [VADA]: 1 });
  });
  it("keeps the cart, and says so, when the model never adds the new dish", async () => {
    const c = await withCart([{ calls: [add(DOSA, { quantity: 0 })] }, { text: "Done!" }], [[DOSA, 1]]);
    expect((await c.say("swap the dosa for a pizza")).reply).toContain("Your cart has not changed.");
    expect(await c.lines()).toEqual({ [DOSA]: 1 });
  });
  it.each<[string, Partial<ProfileInput>, string, string]>([
    ["breaks the diet", { diet: "veg" }, CHICKEN, "swap the idli for chettinad chicken"],
    ["contains an allergen", { allergens: ["gluten"] }, "D0003", "swap the idli for rava upma"],
    ["is over the chat limit", {}, DOSA, "swap the idli for a mysore dosa, max ₹300"],
    ["is over the profile budget", { budget: 300 }, DOSA, "swap the idli for a mysore dosa"],
    ["does not exist", {}, "D9999", "swap the idli for a pizza"],
  ])("keeps the old dish when the new one %s", async (_, profile, dish, text) => {
    const c = await withCart([{ calls: [add(dish)] }, { text: "Not possible." }], [[IDLI, 1]], profile);
    const before = await c.cart();
    expect((await c.say(text)).results[0]!.ok).toBe(false);
    expect(await c.cart()).toEqual(before);
  });
  it("asks before a swap from another restaurant, keeps the quantity, and names what is lost", async () => {
    const c = await withCart(
      [{ calls: [add(NOODLES), preview] }],
      [
        [DOSA, 2],
        [IDLI, 1],
      ],
    );
    const r = await c.say("swap the dosa for hakka noodles");
    expect(r.outcome).toBe("awaiting_cart_replacement");
    expect(r.reply).toMatch(/2 × Mysore Masala Dosa, 1 × Idli Sambar.*2 × Veg Hakka Noodles/);
    expect(await c.lines()).toEqual({ [DOSA]: 2, [IDLI]: 1 });
    const done = await c.say("yes");
    expect(done.outcome).toBe("awaiting_confirmation");
    expect(done.reply).toContain("Total: ₹572");
    expect(await c.lines()).toEqual({ [NOODLES]: 2 });
    expect(await c.orders()).toEqual([]);
  });
  it("does not swap across restaurants after a no or a changed cart", async () => {
    const no = await withCart([{ calls: [add(NOODLES)] }, { text: "Okay." }], [[DOSA, 1]]);
    await no.say("swap the dosa for hakka noodles");
    await no.say("no");
    expect(await no.lines()).toEqual({ [DOSA]: 1 });
    const changed = await withCart([{ calls: [add(NOODLES)] }], [[DOSA, 1]]);
    await changed.say("swap the dosa for hakka noodles");
    await addToCart(ctx, changed.userId, { dish_id: IDLI });
    expect((await changed.say("yes")).reply).toContain("changed after I asked");
    expect(await changed.lines()).toEqual({ [DOSA]: 1, [IDLI]: 1 });
  });
});

describe("the swap on the server", () => {
  const swap = (userId: string, more: object = {}) =>
    addToCart(ctx, userId, { dish_id: VADA, replaces_dish_id: DOSA, ...more });
  it("adds to a dish that is already there, in one version step", async () => {
    const userId = await t.newUser();
    await addToCart(ctx, userId, { dish_id: DOSA, quantity: 2 });
    const { version } = await addToCart(ctx, userId, { dish_id: VADA });
    const cart = await swap(userId);
    expect(cart).toMatchObject({ version: version + 1, total: 858, items: [{ dish_id: VADA, quantity: 3 }] });
  });
  it("refuses a dish that is not in the cart, a quantity of 0 and too many", async () => {
    const userId = await t.newUser();
    await expectError(swap(userId), "NOT_FOUND");
    const before = await addToCart(ctx, userId, { dish_id: DOSA, quantity: 30 });
    await expectError(swap(userId, { quantity: 0 }), "VALIDATION_FAILED");
    const more = await addToCart(ctx, userId, { dish_id: VADA, quantity: 30 });
    await expectError(swap(userId), "QUANTITY_LIMIT");
    expect(before.items).toHaveLength(1);
    expect(await viewCart(ctx, userId)).toEqual(more);
  });
  it("happens once when 10 requests arrive at once, and loses no other change", async () => {
    await t.warmUp();
    const userId = await t.newUser();
    await addToCart(ctx, userId, { dish_id: DOSA, quantity: 2 });
    const results = await Promise.allSettled([
      ...Array.from({ length: 10 }, () => swap(userId)),
      addToCart(ctx, userId, { dish_id: IDLI }),
    ]);
    expect(results.slice(0, 10).filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const { items, total } = await viewCart(ctx, userId);
    expect(Object.fromEntries(items.map((i) => [i.dish_id, i.quantity]))).toEqual({ [VADA]: 2, [IDLI]: 1 });
    expect(total).toBe(858);
  });
});
