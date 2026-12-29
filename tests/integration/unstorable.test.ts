// Characters that PostgreSQL cannot store: the zero character, and half of a character that has two parts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chat } from "../support/genie-client.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const toPreview = {
  calls: [{ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } }, { name: "preview_order" }],
};

describe.each([
  ["the zero character", "\0"],
  ["half a character", "\ud83c"],
])("%s", (_, bad) => {
  it("in a yes places no order, and the preview still waits for a real yes", async () => {
    const c = await chat(t, [toPreview]);
    await c.say("a dosa");
    const refused = await c.post(`yes ${bad}`);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    expect(await c.orders()).toEqual([]);
    expect(await c.history()).toMatchObject({ awaiting_confirmation: true, pending_message: null });
    expect((await c.say("yes")).outcome).toBe("order_placed");
  });
  it("is refused in every other text that is stored or searched for", async () => {
    const c = await chat(t, []);
    const send = async (path: string, method: string, body: object) =>
      (await c.request(path, { method, body: JSON.stringify(body) })).status;
    const address = { label: "Home", line: "12 Test Road", city: "Bengaluru", lat: 12.97, lng: 77.59 };
    expect(await send("/api/profile/addresses", "POST", address)).toBe(201);
    expect(await send("/api/profile/addresses", "POST", { ...address, label: `Home${bad}` })).toBe(400);
    expect(await send("/api/profile/addresses", "POST", { ...address, line: `12 ${bad} Road` })).toBe(400);
    expect(await send("/api/profile", "PATCH", { allergens: [`pea${bad}nut`] })).toBe(400);
  });
  it("from the model is left out, so that the answer can be stored", async () => {
    const c = await chat(t, [
      { calls: [{ name: "search_restaurants", arguments: { query: `do${bad}sa` } }] },
      { text: `Hello${bad} there. 🍕` },
    ]);
    expect((await c.say("hi")).reply).toBe("Hello there. 🍕");
    expect(await c.history()).toMatchObject({
      pending_message: null,
      turns: [{ reply: "Hello there. 🍕", trace: [{ ok: true, arguments: { query: "dosa" } }] }],
    });
  });
});

it("refuses the zero character in a search", async () => {
  const c = await chat(t, []);
  for (const key of ["query", "cuisine"]) {
    expect((await c.request(`/api/restaurants?${key}=a%00b`)).status, key).toBe(400);
  }
});
