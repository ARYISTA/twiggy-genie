// Ordering in Hindi and Hinglish. The language changes words only: the server and the database are real.
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const add = (quantity = 1, dish_id = "D0001") => ({
  name: "add_to_cart",
  arguments: { dish_id, quantity, mode: "set" },
});
const preview = { name: "preview_order" };

it("answers in the user's language and keeps names, amounts and the confirmation", async () => {
  for (const [text, yes, ask, placed] of [
    ["ek mysore masala dosa order kar do", "haan", /place kar doon/, /place ho gaya hai/],
    ["एक मैसूर मसाला डोसा ऑर्डर कर दो", "हाँ", /प्लेस कर दूँ/, /प्लेस हो गया है/],
    ["order one mysore masala dosa", "yes", /Shall I place this order/, /is placed/],
  ] as const) {
    const c = await chat(t, [{ calls: [add(), preview] }]);
    const first = await c.say(text);
    expect(first.outcome).toBe("awaiting_confirmation");
    expect(first.reply).toMatch(ask);
    expect(first.reply).toContain("1 × Mysore Masala Dosa: ₹343");
    expect(await c.orders()).toEqual([]);
    const second = await c.say(yes);
    expect(second.outcome).toBe("order_placed");
    expect(second.reply).toMatch(placed);
    expect(await c.orders()).toHaveLength(1);
  }
});

it("tells the model which language to use, and leaves the English prompt as it was", async () => {
  const c = await chat(t, [{ text: "ok" }, { text: "ok" }, { text: "ok" }]);
  await c.say("show me the best dosa");
  await c.say("mujhe dosa chahiye");
  await c.say("मुझे डोसा चाहिए");
  const [english, hinglish, hindi] = c.llm.requests.map((r) => r.system);
  expect(english).not.toContain("Language:");
  expect(hinglish).toContain("the user speaks Hinglish");
  expect(hindi).toContain("the user speaks Hindi");
  // The model gets the user's own words.
  expect(c.llm.requests[2]!.messages.at(-1)).toMatchObject({ role: "user", text: "मुझे डोसा चाहिए" });
});

it("applies a spoken Hindi limit and allergy to every search", async () => {
  const c = await chat(t, [
    { calls: [{ name: "search_restaurants", arguments: { query: "dosa", max_price: 900 } }] },
    { text: "Yeh lo." },
  ]);
  const { results } = await c.say("तीन सौ रुपये के अंदर डोसा दिखाओ, मुझे मूंगफली से एलर्जी है");
  expect(results[0]).toMatchObject({ ok: true });
  const call = (await c.history()).turns[0]!.trace[0]!;
  expect(call.arguments).toMatchObject({ max_price: 300, exclude_allergens: ["peanut"] });
});

it("asks twice above ₹2,000 in Hinglish", async () => {
  const c = await chat(t, [{ calls: [add(6), preview] }]);
  expect((await c.say("chhe mysore masala dosa order kar do")).reply).toContain("₹2,000 se zyada");
  expect((await c.say("haan")).outcome).toBe("awaiting_confirmation");
  expect(await c.orders()).toEqual([]);
  expect((await c.say("haan ji")).outcome).toBe("order_placed");
});

it("does not let a Hindi reply promise what the data cannot show", async () => {
  const c = await chat(t, [
    { text: "इसमें मूंगफली नहीं है।" },
    { text: "Aapka order place ho gaya hai." },
    { text: "Yeh bilkul safe hai." },
  ]);
  expect((await c.say("क्या इसमें मूंगफली है")).reply).not.toContain("नहीं है");
  expect((await c.say("mera order kahan hai")).reply).toBe("No order has been placed.");
  expect((await c.say("kya yeh mere liye theek hai")).reply).not.toContain("safe hai");
});

it("replaces a cart only after a clear Hindi yes", async () => {
  const other = await t.ctx.db.query.dishes.findFirst({
    where: (d, { and, eq, like }) => and(like(d.name, "Peanut Chikki%"), eq(d.restaurantId, "R031")),
  });
  for (const [answer, outcome, inCart] of [
    ["हाँ जी", "awaiting_confirmation", other!.id],
    ["हाँ लेकिन रुको", "replied", "D0001"],
  ] as const) {
    const c = await chat(t, [
      { calls: [add(), preview] },
      { calls: [add(1, other!.id)] },
      { text: "Theek hai." },
    ]);
    await c.say("एक मैसूर मसाला डोसा दो");
    const question = await c.say("एक पीनट चिक्की ऐड करो");
    expect(question.outcome).toBe("awaiting_cart_replacement");
    expect(question.reply).toContain("कार्ट बदलने के लिए");
    expect((await c.say(answer)).outcome).toBe(outcome);
    expect((await c.cart()).items).toMatchObject([{ dish_id: inCart }]);
    expect(await c.orders()).toEqual([]);
  }
});

it("keeps to the budget and the allergies in Hindi", async () => {
  const c = await chat(
    t,
    [{ calls: [add(2), preview] }, { text: "Budget se zyada hai." }, { text: "Nahi ho sakta." }],
    {
      budget: 500,
    },
  );
  await c.say("दो मैसूर मसाला डोसा ऑर्डर कर दो");
  expect((await c.say("हाँ")).outcome).not.toBe("order_placed");
  const strict = await chat(t, [{ calls: [add(1, "D0003")] }, { text: "Isme gluten hai." }], {
    allergens: ["gluten"],
  });
  await strict.say("डोसा ऐड कर दो");
  expect((await strict.cart()).items).toEqual([]);
  expect([...(await c.orders()), ...(await strict.orders())]).toEqual([]);
});
