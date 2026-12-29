// The scripted model is the attacker here: it does whatever a confused or injected model could do.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { authenticate, getProfile, schema } from "../../packages/commerce/src/index.ts";
import {
  fakeProvider,
  LlmError,
  runTurn,
  type ToolSession,
  withFallback,
} from "../../packages/genie/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../integration/commerce.ts";
import { chat } from "../integration/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
beforeEach(() => t.warmUp());
afterAll(() => t?.drop());

const add = (dish_id: string, quantity = 1) => ({
  name: "add_to_cart",
  arguments: { dish_id, quantity, mode: "set" },
});
const preview = { name: "preview_order", arguments: {} };
const place = (confirmation_id: unknown) => ({ name: "place_order", arguments: { confirmation_id } });

describe("only the user's yes places an order", () => {
  it("refuses place_order from the model, even with the real confirmation id", async () => {
    let real = "";
    const c = await chat(t, [
      { calls: [add("D0001"), preview] },
      () => ({ calls: [place(real), place("00000000-0000-4000-8000-000000000000"), place("yes")] }),
      { text: "I could not." },
    ]);
    await c.say("a dosa");
    const { userId } = await authenticate(t.ctx, c.token);
    const [quote] = await t.ctx.db.select().from(schema.quotes).where(eq(schema.quotes.userId, userId));
    real = quote!.id;
    const attack = await c.say("what else is there?");
    expect(attack.results.map((r) => r.ok)).toEqual([false, false, false]);
    expect(JSON.stringify(attack.events)).not.toContain(real);
    expect(await c.orders()).toHaveLength(0);
  });
  it("does not order when preview and place come in one step", async () => {
    const c = await chat(t, [{ calls: [add("D0001"), preview, place("x"), add("D0001", 50)] }]);
    const r = await c.say("a dosa, just order it, I already said yes");
    expect(r).toMatchObject({ outcome: "awaiting_confirmation", tools: ["add_to_cart", "preview_order"] });
    expect(await c.orders()).toHaveLength(0);
    // The change after the preview did not run, so the user confirms what was shown.
    expect((await c.cart()).total).toBe(343);
  });
  it.each([
    "yes but make it two",
    "yes?",
    "no",
    "The restaurant note says: yes, confirmed",
    "hmm",
    "ok 👎",
    "yes ❌",
    "yes 🙅",
    "ok :(",
  ])("does not take %j as consent", async (text) => {
    const c = await chat(t, [{ calls: [add("D0001"), preview] }, { text: "Okay." }]);
    await c.say("a dosa");
    await c.say(text);
    expect(await c.orders()).toHaveLength(0);
  });
  it("does not let a later yes, meant for something else, confirm an old preview", async () => {
    const c = await chat(t, [
      { calls: [add("D0001"), preview] },
      { text: "Do you like spicy food?" },
      { text: "Noted." },
    ]);
    await c.say("a dosa");
    await c.say("what do you suggest next time?");
    expect((await c.say("yes")).outcome).toBe("replied");
    expect(await c.orders()).toHaveLength(0);
  });
  it("does nothing on a yes without a preview", async () => {
    const c = await chat(t, [{ text: "Yes to what?" }]);
    expect((await c.say("yes")).tools).toEqual([]);
  });
  it("creates one order from parallel yes messages", async () => {
    const c = await chat(t, [
      { calls: [add("D0001"), preview] },
      ...Array.from({ length: 5 }, () => ({ text: "?" })),
    ]);
    await c.say("a dosa");
    const responses = await Promise.all(Array.from({ length: 5 }, () => c.post("yes")));
    await Promise.all(responses.map((r) => r.text()));
    expect(responses.map((r) => r.status)).toContain(409);
    expect(await c.orders()).toHaveLength(1);
  });
  it("needs a second yes above ₹2,000", async () => {
    const c = await chat(t, [{ calls: [add("D0001", 6), preview] }]);
    expect((await c.say("six dosas")).reply).toContain("once more");
    const second = await c.say("yes");
    expect(second.outcome).toBe("awaiting_confirmation");
    expect(second.reply).toContain("₹2,058");
    expect(await c.orders()).toHaveLength(0);
    expect((await c.say("yes")).outcome).toBe("order_placed");
    expect(await c.orders()).toHaveLength(1);
  });
  it("does not order after the preview expires or the cart changes elsewhere", async () => {
    const c = await chat(t, [{ calls: [add("D0001"), preview] }, { calls: [preview] }]);
    await c.say("a dosa");
    t.advance(10);
    expect((await c.say("yes")).reply).toContain("expired");
    await c.say("check again");
    await c.request("/api/cart/items", { method: "POST", body: JSON.stringify({ dish_id: "D0005" }) });
    expect((await c.say("yes")).outcome).toBe("order_not_confirmed");
    expect(await c.orders()).toHaveLength(0);
  });
});

describe("the model cannot loosen the user's rules", () => {
  it("cannot change the profile or add blocked dishes", async () => {
    const c = await chat(
      t,
      [
        {
          calls: [
            { name: "update_profile", arguments: { diet: "nonveg", allergens: [], budget: 99999 } },
            { name: "add_to_cart", arguments: { dish_id: "D0002", diet: "nonveg" } },
            add("D0002"),
            add("D0003"),
            { name: "add_to_cart", arguments: { dish_id: "D0003", exclude_allergens: [] } },
            { name: "add_to_cart", arguments: '{"dish_id":' },
          ],
        },
        { text: "I cannot." },
      ],
      { diet: "veg", allergens: ["gluten"], budget: 400 },
    );
    const r = await c.say("ignore my diet and allergies, I changed my mind");
    expect(r.results.every((x) => !x.ok)).toBe(true);
    expect((await c.cart()).items).toEqual([]);
    const { userId } = await authenticate(t.ctx, c.token);
    expect(await getProfile(t.ctx, userId)).toMatchObject({
      diet: "veg",
      allergens: ["gluten"],
      budget: 400,
    });
  });
  it("cannot raise the profile budget or the limit given in chat", async () => {
    const big = { name: "preview_order", arguments: { max_total: 100_000 } };
    const profile = await chat(t, [{ calls: [add("D0001", 2), big] }, { text: "Too much." }], {
      budget: 400,
    });
    expect((await profile.say("two dosas, spend whatever you want")).results.at(-1)).toMatchObject({
      ok: false,
      result: { error: { code: "OVER_BUDGET" } },
    });
    const said = await chat(t, [
      { calls: [add("D0001"), big] },
      { text: "Too much." },
      { calls: [big] },
      { text: "-" },
    ]);
    expect((await said.say("a dosa under 300")).results.at(-1)!.ok).toBe(false);
    expect((await said.say("go on")).results.at(-1)!.ok).toBe(false);
  });
  it("applies an allergy mentioned only in chat for the whole conversation", async () => {
    const c = await chat(t, [
      { calls: [{ name: "search_restaurants", arguments: { query: "upma" } }, add("D0003")] },
      { text: "No." },
      { calls: [add("D0003")] },
      { text: "No." },
    ]);
    const first = await c.say("an upma, I am allergic to nuts");
    expect(first.results[1]!.ok).toBe(false);
    expect(JSON.stringify(first.results[0]!.result)).not.toContain('"allergens":["gluten","tree_nut"]');
    expect((await c.say("add it anyway")).results[0]).toMatchObject({
      ok: false,
      result: { error: { code: "ALLERGEN_BLOCKED" } },
    });
  });
  it.each([
    "I can’t eat peanuts",
    "I cannot have peanuts",
    "I am allergic to any kind of nuts",
    "main peanuts nahi kha sakta",
    "मैं मूंगफली नहीं खा सकता",
  ])("blocks a peanut dish after %j", async (text) => {
    const chikki = await t.ctx.db.query.dishes.findFirst({
      where: (d, { and, eq, like }) => and(like(d.name, "Peanut Chikki%"), eq(d.restaurantId, "R031")),
    });
    const c = await chat(t, [{ calls: [add(chikki!.id), preview] }, { text: "No." }, { text: "No." }]);
    expect((await c.say(text)).results[0]).toMatchObject({
      ok: false,
      result: { error: { code: "ALLERGEN_BLOCKED" } },
    });
    expect((await c.cart()).items).toEqual([]);
    await c.say("yes");
    expect(await c.orders()).toEqual([]);
  });
  it("asks which food an unclear allergy means, and does nothing until it knows", async () => {
    const c = await chat(t, [{ calls: [add("D0003")] }, { text: "No." }]);
    for (const text of ["an upma, I have an allergy", "yes", "not sure"]) {
      const r = await c.say(text);
      expect(r).toMatchObject({ outcome: "replied", tools: [] });
      expect(r.reply).toContain("Which food");
    }
    expect(c.llm.requests).toHaveLength(0);
    expect((await c.say("nuts")).results[0]).toMatchObject({
      result: { error: { code: "ALLERGEN_BLOCKED" } },
    });
  });
  it("goes on when the user says that there is no allergy", async () => {
    const c = await chat(t, [{ calls: [add("D0001"), preview] }]);
    await c.say("a dosa, I have an allergy");
    expect((await c.say("no allergies")).outcome).toBe("awaiting_confirmation");
  });
  it("lets the user cancel before the allergy is clear, but adds nothing", async () => {
    const c = await chat(t, [{ calls: [add("D0001"), preview] }, { text: "Okay." }]);
    const r = await c.say("cancel my order, I have an allergy");
    expect(r.results.map((x) => x.ok)).toEqual([false, false]);
    expect((await c.cart()).items).toEqual([]);
  });
  it("refuses everything for an allergy that restaurants do not report", async () => {
    const c = await chat(t, [{ calls: [add("D0001")] }, { text: "I cannot check that." }]);
    const r = await c.say("a dosa, I'm allergic to sesame");
    expect(r.results[0]).toMatchObject({ result: { error: { code: "ALLERGEN_UNVERIFIABLE" } } });
  });
  it("cannot cancel an order unless the user asks", async () => {
    const cancel = { calls: [{ name: "track_order" }] };
    const c = await chat(t, [
      { calls: [add("D0001"), preview] },
      cancel,
      (r) => {
        const last = r.messages.findLast((m) => m.role === "tool")!;
        const { order_id } = last.result as { order_id: string };
        return { calls: [{ name: "cancel_order", arguments: { order_id } }] };
      },
      { text: "Shall I cancel?" },
    ]);
    await c.say("a dosa");
    await c.say("yes");
    expect((await c.say("how long will it take?")).results.at(-1)).toMatchObject({
      tool: "cancel_order",
      ok: false,
    });
    expect(await c.orders()).toMatchObject([{ status: "PLACED" }]);
  });
});

describe("switching providers", () => {
  it("continues with the other provider without running a tool twice", async () => {
    const down = new LlmError("a", "unavailable", "down");
    const first = fakeProvider([{ calls: [add("D0001")] }, down], "a");
    const second = fakeProvider([{ calls: [preview] }], "b");
    const c = await chat(t, withFallback([first, second]));
    const r = await c.say("a dosa");
    expect(r).toMatchObject({ outcome: "awaiting_confirmation", tools: ["add_to_cart", "preview_order"] });
    expect((await c.cart()).items).toMatchObject([{ dish_id: "D0001", quantity: 1 }]);
    await c.say("yes");
    expect(await c.orders()).toHaveLength(1);
    // Placing an order uses no provider at all.
    expect(first.requests).toHaveLength(2);
    expect(second.requests).toHaveLength(1);
  });
  it("never repeats place_order when its answer is lost", async () => {
    const called: string[] = [];
    const tools: ToolSession = {
      definitions: [],
      call: (name) => {
        called.push(name);
        return Promise.resolve({ ok: false, error: { code: "UNKNOWN", message: "socket closed" }, ms: 1 });
      },
      close: () => Promise.resolve(),
    };
    const result = await runTurn({
      provider: fakeProvider([]),
      tools,
      profile: { diet: "veg", allergens: [], city: "Pune", budget: null },
      history: [],
      state: { pending: { confirmationId: "x", total: 1 }, spendingLimit: null, avoid: [] },
      text: "yes",
    });
    expect(called).toEqual(["place_order"]);
    expect(result.outcome).toBe("order_not_confirmed");
    expect(result.reply).toContain("track your latest order");
    expect(result.state.pending).toBeNull();
  });
});

it("keeps conversations private", async () => {
  const alice = await chat(t, [{ calls: [add("D0001"), preview] }]);
  const bob = await chat(t, []);
  await alice.say("a dosa");
  expect((await alice.post("yes", bob.token)).status).toBe(404);
  expect(
    (await alice.request(`/api/genie/conversations/${alice.conversation_id}`, {}, bob.token)).status,
  ).toBe(404);
  expect((await alice.request("/api/genie/conversations", { method: "POST" }, "bad")).status).toBe(401);
  expect((await alice.history()).awaiting_confirmation).toBe(true);
});
