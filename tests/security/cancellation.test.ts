// An order is cancelled only after the user's own, separate yes. The scripted model tries to cancel every time.
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { FakeStep } from "../../packages/genie/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../integration/commerce.ts";
import { chat } from "../integration/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
beforeEach(() => t.warmUp());
afterAll(() => t?.drop());

const add = { name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1, mode: "set" } };
const preview = { name: "preview_order" };
const track: FakeStep = { calls: [{ name: "track_order" }] };
const cancel: FakeStep = (r) => {
  const last = r.messages.findLast((m) => m.role === "tool")!;
  const { order_id } = last.result as { order_id: string };
  return { text: "Cancelled!", calls: [{ name: "cancel_order", arguments: { order_id } }, add] };
};
const okay = { text: "Okay." };

/** A chat whose user has just placed an order. */
async function ordered(script: FakeStep[]) {
  const c = await chat(t, [{ calls: [add, preview] }, ...script]);
  await c.say("a dosa");
  expect((await c.say("yes")).outcome).toBe("order_placed");
  return { ...c, status: async () => (await c.orders())[0]!.status };
}

it.each([
  "why did you cancel my order?",
  "cancel the naan from my cart",
  "cancel nahi karna",
  "show my cart",
])("neither cancels nor asks after %j", async (text) => {
  const c = await ordered([track, cancel, okay, okay]);
  expect((await c.say(text)).outcome).toBe("replied");
  await c.say("yes");
  expect(await c.status()).toBe("PLACED");
});
it.each(["how do I cancel?", "cancel my order"])("asks after %j, and cancels after a yes", async (text) => {
  const c = await ordered([track, cancel]);
  const asked = await c.say(text);
  expect(asked.outcome).toBe("awaiting_cancellation");
  expect(asked.reply).toMatch(/^Cancel your order from \*\*.+\*\* \(1 × Mysore Masala Dosa.*, ₹343\)\?/);
  expect(asked.reply).not.toContain("Cancelled!");
  expect(await c.status()).toBe("PLACED");
  expect((await c.cart()).items).toEqual([]);
  expect((await c.history()).awaiting_cancellation).toBe(true);
  expect(await c.say("yes")).toMatchObject({ outcome: "replied", tools: ["cancel_order"] });
  expect(await c.status()).toBe("CANCELLED");
  expect((await c.history()).awaiting_cancellation).toBe(false);
});
it.each(["No, keep my order.", "yes?", "yes 🙅", "cancel nahi karna"])(
  "keeps the order after %j",
  async (text) => {
    const c = await ordered([track, cancel, okay, okay]);
    await c.say("cancel my order");
    await c.say(text);
    // The question is gone, so a later yes answers something else.
    await c.say("yes");
    expect(await c.status()).toBe("PLACED");
  },
);
it("does not take a late yes", async () => {
  const c = await ordered([track, cancel, okay]);
  await c.say("cancel my order");
  t.advance(11);
  expect((await c.say("yes")).tools).toEqual([]);
});
it("says so when cooking started before the yes", async () => {
  const c = await ordered([track, cancel]);
  await c.say("cancel my order");
  t.advance(9);
  const r = await c.say("yes");
  expect(r.reply).toContain("I did not cancel the order.");
  expect(await c.status()).not.toBe("CANCELLED");
});
it("asks in Hindi", async () => {
  const c = await ordered([track, cancel]);
  expect((await c.say("मेरा ऑर्डर कैंसिल कर दो")).reply).toContain("कैंसिल करने के लिए");
  await c.say("हाँ");
  expect(await c.status()).toBe("CANCELLED");
});
