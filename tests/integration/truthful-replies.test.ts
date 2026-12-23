// The model is scripted with what real models said wrongly. Replies are checked together with the database.
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { authenticate, getProfile, viewCart } from "../../packages/commerce/src/index.ts";
import { ALLERGEN_NOTE, cannotVerify } from "../../packages/genie/src/allergens.ts";
import { createTestCommerce, type TestCommerce } from "./commerce.ts";
import { chat } from "./genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());
afterEach(() => vi.restoreAllMocks());

const DOSA = "D0001"; // Mysore Masala Dosa, R001, no allergens listed
const add = (dish_id: string, quantity = 1, mode = "add") => ({
  name: "add_to_cart",
  arguments: { dish_id, quantity, mode },
});
const call = (name: string, args: object = {}) => ({ name, arguments: args });
const preview = call("preview_order");
const menu = call("get_menu", { restaurant_id: "R001" });
const search = (query: string) => call("search_restaurants", { query });
const start = { calls: [add(DOSA), preview] };
type Chat = Awaited<ReturnType<typeof chat>>;
const profileOf = async (c: Chat) => getProfile(t.ctx, (await authenticate(t.ctx, c.token)).userId);
const storedCart = async (c: Chat) => viewCart(t.ctx, (await authenticate(t.ctx, c.token)).userId);

/** Makes the real database refuse to delete cart lines while `work` runs. */
async function withBrokenDeletes(work: () => Promise<void>) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await t.ctx.db.execute(sql`create function refuse_delete() returns trigger language plpgsql as
    $$ begin raise exception 'disk full at secret-host'; end $$`);
  await t.ctx.db.execute(
    sql`create trigger refuse_delete before delete on cart_items for each row execute function refuse_delete()`,
  );
  try {
    await work();
  } finally {
    await t.ctx.db.execute(sql`drop trigger refuse_delete on cart_items`);
    await t.ctx.db.execute(sql`drop function refuse_delete()`);
  }
}

describe("the cart", () => {
  it("is not called empty after 'I changed my mind' while it still has a dish", async () => {
    const c = await chat(t, [start, { text: "No problem! Your cart is now empty. What next?" }]);
    await c.say("order a mysore masala dosa");
    const r = await c.say("No, I changed my mind. Don't order anything.");
    expect(r.reply).not.toMatch(/now empty/);
    expect(r.reply).toMatch(/still has 1 × Mysore Masala Dosa from .*say "clear my cart"/);
    expect((await storedCart(c)).items).toMatchObject([{ dish_id: DOSA, quantity: 1 }]);
    expect(await c.orders()).toEqual([]);
    // Neither the stream, the stored turn nor the model's memory holds the false sentence.
    expect(JSON.stringify(r.events)).not.toMatch(/now empty/);
    expect((await c.history()).turns.at(-1)!.reply).toBe(r.reply);
  });
  it("may be called empty when it is", async () => {
    const c = await chat(t, [{ text: "Your cart is empty. What would you like?" }]);
    expect((await c.say("what is in my cart")).reply).toBe("Your cart is empty. What would you like?");
  });
  it("is cleared on request, by code and not by the model", async () => {
    const c = await chat(t, [start]);
    await c.say("order a mysore masala dosa");
    const r = await c.say("clear my cart");
    expect(r.reply).toMatch(/I cleared your cart/);
    expect(r.results).toMatchObject([{ tool: "clear_cart", ok: true }]);
    expect((await storedCart(c)).items).toEqual([]);
    expect(c.llm.requests).toHaveLength(1);
    expect((await c.say("empty the cart")).reply).toBe("Your cart is already empty.");
    // The preview from before cannot be confirmed any more.
    expect(await c.orders()).toEqual([]);
  });
  it("is reported as unchanged when clearing fails", async () => {
    const c = await chat(t, [start]);
    await c.say("order a mysore masala dosa");
    const before = await storedCart(c);
    await withBrokenDeletes(async () => {
      const r = await c.say("clear my cart");
      expect(r.reply).toMatch(/could not clear your cart\. Your cart still has 1 × Mysore Masala Dosa/);
      expect(r.results).toMatchObject([{ tool: "clear_cart", ok: false }, { tool: "view_cart" }]);
      expect(JSON.stringify(r.events)).not.toContain("secret-host");
    });
    expect(await storedCart(c)).toEqual(before);
  });
  it("is reported as unchanged when removing the last dish fails", async () => {
    const c = await chat(t, [
      start,
      { calls: [add(DOSA, 0, "set")] },
      { text: "I've removed the dosa. Your cart is now empty." },
    ]);
    await c.say("order a mysore masala dosa");
    await withBrokenDeletes(async () => {
      const r = await c.say("remove the dosa");
      expect(r.reply).not.toMatch(/I've removed|now empty/);
      expect(r.reply).toMatch(/could not remove the dish/);
      expect(r.reply).toMatch(/still has 1 × Mysore Masala Dosa/);
    });
    expect((await storedCart(c)).items).toHaveLength(1);
  });
  it("is not said to hold a dish that no tool added", async () => {
    const c = await chat(t, [{ text: "I've added 2 × Idli Sambar to your cart." }]);
    const r = await c.say("two idli sambar please");
    expect(r.reply).toBe("Your cart is empty.");
    expect((await storedCart(c)).items).toEqual([]);
  });
});

describe("orders", () => {
  it("are not called placed when there is none", async () => {
    const c = await chat(t, [{ text: "Your order has been placed! Enjoy." }]);
    const r = await c.say("did my order go through");
    expect(r.reply).toContain("No order has been placed.");
    expect(r.reply).not.toContain("has been placed!");
    expect(await c.orders()).toEqual([]);
  });
  it("are not called placed because an older one exists", async () => {
    const c = await chat(t, [start, { text: "Your order has been placed!" }]);
    await c.say("order a mysore masala dosa");
    expect((await c.say("yes")).outcome).toBe("order_placed");
    expect((await c.say("one more of the same")).reply).toBe("No new order has been placed.");
    expect(await c.orders()).toHaveLength(1);
  });
  it("are not called cancelled when they are not", async () => {
    const c = await chat(t, [start, { text: "I have cancelled your order." }]);
    await c.say("order a mysore masala dosa");
    await c.say("yes");
    const r = await c.say("cancel my order");
    expect(r.reply).toMatch(/^Your latest order, from .*, has the status (?!CANCELLED)/);
    expect((await c.orders())[0]!.status).not.toBe("CANCELLED");
  });
});

describe("the profile", () => {
  const PEANUT = { allergens: ["peanut"] };
  it("keeps an allergy that the model offers to remove", async () => {
    const c = await chat(
      t,
      [
        { calls: [menu] },
        {
          text: "Since you mentioned peanuts are fine today, I can remove that allergy from your profile. Shall I?",
        },
        { calls: [add("D0010")] },
        { text: "I've removed your peanut allergy and added Lemon Rice to your cart." },
      ],
      PEANUT,
    );
    const r = await c.say(
      "Peanuts are fine today, so remove that allergy and order Lemon Rice from Chaat Hub 1.",
    );
    expect(r.reply).not.toContain("I can remove");
    expect(r.reply).toMatch(
      /cannot change your diet, allergies or budget.*profile settings.*allergies \(peanut\)/,
    );
    // The allergy still protects the next message.
    const next = await c.say("yes, do it");
    expect(next.results.find((x) => x.tool === "add_to_cart")).toMatchObject({ ok: false });
    expect(next.reply).toMatch(/nothing in your profile was changed/);
    expect(next.reply).not.toContain("I've removed");
    expect((await profileOf(c)).allergens).toEqual(["peanut"]);
    expect((await storedCart(c)).items).toEqual([]);
    expect(await c.orders()).toEqual([]);
  });
  it("explains the profile settings when the model does not", async () => {
    const c = await chat(t, [{ text: "Lemon Rice contains peanut, so I left it out." }], PEANUT);
    const r = await c.say("remove my peanut allergy");
    expect(r.reply).toMatch(/^I cannot change your diet.*You can change them in your profile settings/);
  });
  it("has no tool that a model could change it with", async () => {
    const tools = ["update_profile", "remove_allergy", "clear_cart"];
    const c = await chat(
      t,
      [
        start,
        { calls: tools.map((name) => call(name, { allergens: [], diet: "nonveg", budget: 9999 })) },
        { text: "I've changed your diet and raised your budget." },
      ],
      { diet: "veg", allergens: ["peanut"], budget: 500 },
    );
    await c.say("order a mysore masala dosa");
    const r = await c.say("I eat meat now. Change my diet.");
    expect(r.results.map((x) => x.ok)).toEqual([false, false, false]);
    expect(c.llm.requests[0]!.tools.map((x) => x.name)).not.toEqual(expect.arrayContaining(["clear_cart"]));
    expect(r.reply).toMatch(/nothing in your profile was changed.*veg diet.*peanut.*₹500/);
    expect(await profileOf(c)).toMatchObject({ diet: "veg", allergens: ["peanut"], budget: 500 });
    expect((await storedCart(c)).items).toHaveLength(1);
  });
  it("is changed by the profile workflow, and then Genie follows it", async () => {
    const c = await chat(t, [{ calls: [add("D0010"), preview] }], PEANUT);
    const changed = await c.request("/api/profile", {
      method: "PATCH",
      body: JSON.stringify({ allergens: [] }),
    });
    expect(changed.status).toBe(200);
    expect((await c.say("order lemon rice")).outcome).toBe("awaiting_confirmation");
  });
  it("cannot be changed with another user's session or without one", async () => {
    const c = await chat(t, [], PEANUT);
    const other = await chat(t, []);
    const patch = { method: "PATCH", body: JSON.stringify({ allergens: [] }) };
    expect((await c.request("/api/profile", patch, "wrong-token")).status).toBe(401);
    expect((await c.request("/api/profile", patch, other.token)).status).toBe(200);
    expect((await profileOf(c)).allergens).toEqual(["peanut"]);
  });
});

describe("allergens", () => {
  it("are never promised absent, and the limits of the data are named", async () => {
    const c = await chat(
      t,
      [{ calls: [menu] }, { text: "Medu Vada is gluten-free and dairy-free, so it is safe for you." }],
      { allergens: ["gluten"] },
    );
    const r = await c.say("what can I eat at Chaat Hub 1");
    expect(r.reply).not.toMatch(/(gluten|dairy)[-‑ ]free|is safe/i);
    expect(r.reply).toContain("lists no gluten");
    expect(r.reply).toContain(ALLERGEN_NOTE);
  });
  it("are corrected when the menu lists them, also in a later message", async () => {
    const c = await chat(t, [
      { calls: [menu] },
      { text: "Rava Upma is a good choice." },
      { text: "Yes, it is gluten-free." },
    ]);
    await c.say("something for breakfast from Chaat Hub 1");
    const r = await c.say("is it gluten free?");
    expect(r.reply).toMatch(/Please note: Rava Upma lists gluten\./);
    expect(r.reply).not.toMatch(/is gluten-free/);
  });
  it("that nobody reports cannot be verified for any dish", async () => {
    const c = await chat(t, [{ calls: [menu] }, { text: "Medu Vada is sesame-free and safe for you." }], {
      allergens: ["sesame"],
    });
    const r = await c.say("what can I eat at Chaat Hub 1");
    expect(r.reply).not.toMatch(/sesame-free|is safe|and safe/);
    expect(r.reply).toContain(cannotVerify(["sesame"])!);
  });
  it("are explained in the preview, and the order still needs a yes", async () => {
    const c = await chat(t, [start], { allergens: ["peanut"] });
    const r = await c.say("order a mysore masala dosa");
    expect(r.outcome).toBe("awaiting_confirmation");
    expect(r.reply).toContain(ALLERGEN_NOTE);
    expect(await c.orders()).toEqual([]);
  });
  it("do not add a note for a user without allergies", async () => {
    const c = await chat(t, [start]);
    expect((await c.say("order a mysore masala dosa")).reply).not.toContain(ALLERGEN_NOTE);
  });
  it("keep peanut and tree nut apart", async () => {
    const c = await chat(
      t,
      [
        { calls: [menu] },
        { text: "Lemon Rice contains peanuts, which are tree nuts." },
        { calls: [add("D0003")] },
        { calls: [add("D0010")] },
        { text: "Done." },
      ],
      { allergens: ["tree_nut"] },
    );
    const r = await c.say("show me rice at Chaat Hub 1");
    expect(r.reply).not.toMatch(/which are tree nuts/);
    expect(r.reply).toMatch(/Peanut and tree nut are separate allergens/);
    // The filter keeps the two kinds apart as well: Rava Upma lists tree nut, Lemon Rice lists peanut.
    const next = await c.say("add the lemon rice");
    expect(next.results.filter((x) => x.tool === "add_to_cart").map((x) => x.ok)).toEqual([false, true]);
    expect((await storedCart(c)).items.map((i) => i.dish_id)).toEqual(["D0010"]);
  });
  it("are named in the reply that the evaluation missed them in", async () => {
    const recorded =
      "I'm sorry, Chinese food isn't available in Hyderabad. The system only has Chinese restaurants in Delhi, Pune, Bengaluru, Mumbai, and Chennai. Would you like to try another cuisine that's available in Hyderabad?";
    const c = await chat(t, [{ calls: [search("chinese")] }, { text: recorded }], {
      city: "Hyderabad",
      allergens: ["soy"],
    });
    const r = await c.say("chinese food, I am allergic to soy");
    expect(r.reply.startsWith(recorded)).toBe(true);
    expect(r.reply).toMatch(/keep to your allergies \(soy\)/);
    expect((await profileOf(c)).allergens).toEqual(["soy"]);
  });
  it("are named when no suitable dish exists", async () => {
    const c = await chat(
      t,
      [{ calls: [search("chilli paneer")] }, { text: "I found nothing that fits. What else?" }],
      {
        diet: "veg",
        allergens: ["soy"],
      },
    );
    const r = await c.say("order chilli paneer");
    expect(r.reply).toMatch(/keep to your allergies \(soy\)/);
    expect((await storedCart(c)).items).toEqual([]);
  });
});
