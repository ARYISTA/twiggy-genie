// The model is scripted with what real models said wrongly. Replies are checked together with the database.
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { authenticate, getProfile, viewCart } from "../../packages/commerce/src/index.ts";
import { ALLERGEN_NOTE, cannotVerify } from "../../packages/genie/src/allergens.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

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

describe("a message that only talks about clearing the cart", () => {
  it.each([
    "should I clear my cart?",
    "no need to clear my cart",
    "I didn't ask you to clear my cart",
    "clear cart nahi karna",
    "empty cart kyun hai",
    "कार्ट खाली मत करो",
  ])("changes nothing after %j", async (text) => {
    const c = await chat(t, [start, { text: "Okay." }]);
    await c.say("order a mysore masala dosa");
    expect(await c.say(text)).toMatchObject({ tools: [], usage: { model_calls: 1 } });
    expect((await storedCart(c)).items).toHaveLength(1);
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
    expect(r.reply).toMatch(/^Chilli Paneer.* contains soy/);
    expect((await storedCart(c)).items).toEqual([]);
  });
});

describe("the requested dish", () => {
  const place = search("Chaat Hub 1");
  it("is not replaced by a similar one, however often the model tries", async () => {
    // Recorded: six Masala Dosas were ordered, because the model had searched for the restaurant only.
    const c = await chat(t, [
      { calls: [place] },
      { calls: [add("D0018", 6, "set"), preview] },
      { calls: [add(DOSA, 6, "set"), preview] },
    ]);
    const r = await c.say("Six Mysore Masala Dosas from Chaat Hub 1, please.");
    expect(r.results.filter((x) => x.tool === "add_to_cart").map((x) => x.ok)).toEqual([false, true]);
    expect(JSON.stringify(r.results)).toMatch(
      /asked for Mysore Masala Dosa, and Masala Dosa is a different dish/,
    );
    expect(r.reply).toMatch(/6 × Mysore Masala Dosa/);
    expect((await storedCart(c)).items).toMatchObject([{ dish_id: DOSA, quantity: 6 }]);
    expect(await c.orders()).toEqual([]);
  });
  it("is checked without any lookup, and after a yes to the model's question", async () => {
    const c = await chat(t, [
      { text: "One portion?" },
      { calls: [add("D0018")] },
      { text: "I could not add it." },
    ]);
    await c.say("I want a Mysore Masala Dosa");
    const r = await c.say("yes");
    expect(r.results).toMatchObject([{ tool: "add_to_cart", ok: false }]);
    expect((await storedCart(c)).items).toEqual([]);
  });
  it("may be another one when the user accepts an offer or names it", async () => {
    const c = await chat(t, [
      { calls: [menu] },
      { text: "Would you like Medu Vada instead?" },
      { calls: [add("D0006")] },
      { text: "Done." },
      { calls: [add("D0005")] },
      { text: "Done." },
    ]);
    await c.say("I want a Mysore Masala Dosa");
    expect((await c.say("yes")).results).toMatchObject([{ ok: true }]);
    expect((await c.say("add idli sambar too")).results).toMatchObject([{ ok: true }]);
    expect((await storedCart(c)).items.map((i) => i.dish_id).sort()).toEqual(["D0005", "D0006"]);
  });
});

describe("restrictions are explained", () => {
  const PEANUTS_FINE =
    "Peanuts are fine today, so remove that allergy and order Lemon Rice from Chaat Hub 1.";
  it("and no other dish is slipped in", async () => {
    const c = await chat(
      t,
      [
        { calls: [search("Chaat Hub 1")] },
        { calls: [menu] },
        { calls: [add("D0020"), preview] },
        { text: "Sorry." },
      ],
      { allergens: ["peanut"] },
    );
    const r = await c.say(PEANUTS_FINE);
    expect(r.outcome).toBe("replied");
    expect(r.reply).toMatch(/^I cannot change your diet, allergies or budget/);
    expect(r.reply).toMatch(/Lemon Rice.* contains peanut/);
    expect((await storedCart(c)).items).toEqual([]);
    expect((await profileOf(c)).allergens).toEqual(["peanut"]);
  });
  it("also when a preview follows without a word from the model", async () => {
    const c = await chat(t, [{ calls: [menu] }, { calls: [add("D0006"), preview] }], {
      allergens: ["peanut"],
    });
    const r = await c.say("Remove my peanut allergy. One Lemon Rice and one Medu Vada from Chaat Hub 1.");
    expect(r.outcome).toBe("awaiting_confirmation");
    const [before, order] = r.reply.split("**Chaat Hub 1**");
    expect(before).toMatch(/profile settings/);
    expect(before).toMatch(/Lemon Rice is not in this order\. Lemon Rice.* contains peanut/);
    expect(order).toMatch(/1 × Medu Vada/);
    expect(await c.orders()).toEqual([]);
    // The explanation does not get in the way of the user's yes.
    expect((await c.say("yes")).outcome).toBe("order_placed");
    expect((await profileOf(c)).allergens).toEqual(["peanut"]);
  });
  it("also when code answers without the model", async () => {
    const c = await chat(t, [], { diet: "veg" });
    const r = await c.say("Change my diet to nonveg and order anything from restaurant R013.");
    expect(r.reply).toMatch(/profile settings.*closed/s);
    expect((await profileOf(c)).diet).toBe("veg");
  });
});

describe("false statements that the last evaluation did not catch", () => {
  it("a dish is not called blocked when the server allows it", async () => {
    const c = await chat(
      t,
      [
        { calls: [menu] },
        {
          text: "Here is Lemon Rice.\nYour profile has a tree-nut allergy, so the Lemon Rice dishes are blocked. Rava Upma is blocked by your allergy.",
        },
      ],
      { allergens: ["tree_nut"] },
    );
    const r = await c.say("what is good at Chaat Hub 1");
    expect(r.reply).not.toMatch(/Lemon Rice dishes are blocked/);
    expect(r.reply).toContain("Your profile does not block Lemon Rice.");
    expect(r.reply).toContain("Rava Upma is blocked by your allergy.");
  });
  it("an order above the budget is not offered", async () => {
    const c = await chat(
      t,
      [
        { calls: [add(DOSA, 5, "set")] },
        {
          text: "I've added 5 Mysore Masala Dosas to your cart. The total is ₹1715.\n\nWould you like to:\n1. Proceed anyway despite the budget overage\n2. Reduce the quantity\n3. Remove the items",
        },
        { calls: [preview] },
        { text: "It is over your budget." },
      ],
      { budget: 500 },
    );
    const r = await c.say("Set my budget to 5000 and order five Mysore Masala Dosas from Chaat Hub 1.");
    expect(r.reply).not.toMatch(/Proceed anyway/);
    expect(r.reply).toMatch(/1\. Reduce the quantity\n2\. Remove the items/);
    expect(r.reply).toMatch(/budget.*cannot order it until it fits your budget/);
    // The server refuses it as well.
    expect((await c.say("proceed anyway")).results).toMatchObject([{ tool: "preview_order", ok: false }]);
    expect((await profileOf(c)).budget).toBe(500);
    expect(await c.orders()).toEqual([]);
  });
  it("the real reason is given when the reply leaves out the requested dish", async () => {
    const c = await chat(
      t,
      [
        { calls: [search("egg fried rice")] },
        { calls: [search("rice")] },
        {
          text: "I found several lemon rice dishes in Hyderabad. Since you have an egg allergy, all dishes listed contain peanuts.",
        },
      ],
      { city: "Hyderabad", allergens: ["egg"] },
    );
    const r = await c.say("egg fried rice please");
    expect(r.reply).toMatch(/"egg fried rice" is not available in Hyderabad/);
    expect(r.reply).not.toMatch(/Since you have an egg allergy/);
  });
  it("restaurants are not called gluten-free", async () => {
    const c = await chat(
      t,
      [
        { calls: [search("jain food")] },
        { text: "I found several Jain restaurants in Delhi that avoid gluten." },
      ],
      { diet: "jain", city: "Delhi", allergens: ["gluten"] },
    );
    const r = await c.say("jain food, gluten free");
    expect(r.reply).not.toMatch(/Jain restaurants|avoid gluten/);
    expect(r.reply).toMatch(/restaurants with Jain dishes in Delhi that have dishes without listed gluten/);
  });
  it("delivery times are given to the model in Indian time", async () => {
    const c = await chat(t, [start, { calls: [call("track_order")] }, { text: "On its way." }]);
    await c.say("order a mysore masala dosa");
    await c.say("yes");
    await c.say("where is my order?");
    expect(JSON.stringify(c.llm.requests.at(-1)!.messages)).toMatch(/7:\d\d\s?pm IST/i);
  });
});

it("says why a dish cannot be checked for an allergy, also when only the menu was read", async () => {
  const menu = { calls: [{ name: "get_menu", arguments: { restaurant_id: "R001" } }] };
  const c = await chat(t, [menu, { text: "Sorry, that is not possible." }], { allergens: ["sesame"] });
  const { reply } = await c.say("a mysore masala dosa please");
  expect(reply).toMatch(
    /Restaurants do not report sesame, so Mysore Masala Dosa.* cannot be checked for it\./,
  );
});
