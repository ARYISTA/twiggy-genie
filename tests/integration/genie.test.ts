import { and, asc, eq, lt } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { schema } from "../../packages/commerce/src/index.ts";
import { historyFor, recentTurns, summaryFor } from "../../packages/genie/src/conversations.ts";
import { LlmError, type LlmRequest } from "../../packages/genie/src/index.ts";
import { createApp } from "../../apps/server/src/app.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const add = (dish_id: string, quantity = 1, mode = "add") => ({
  name: "add_to_cart",
  arguments: { dish_id, quantity, mode },
});
const preview = { name: "preview_order" };
const lastResult = (r: LlmRequest) => r.messages.findLast((m) => m.role === "tool")!;

it("orders over several turns: search, preview, make it two, swap, yes, track, cancel", async () => {
  const c = await chat(t, [
    {
      text: "Let me look.",
      calls: [{ name: "search_restaurants", arguments: { query: "dosa", min_spice: 4 } }],
    },
    { calls: [add("D0001"), preview] },
    { calls: [add("D0001", 2, "set"), preview] },
    { calls: [add("D0001", 0, "set"), add("D0005"), preview] },
    { calls: [{ name: "track_order" }] },
    { text: "It is placed." },
    { calls: [{ name: "track_order" }] },
    (r) => ({
      calls: [
        {
          name: "cancel_order",
          arguments: { order_id: (lastResult(r) as { result: { order_id: string } }).result.order_id },
        },
      ],
    }),
  ]);
  const first = await c.say("a spicy dosa please");
  expect(first).toMatchObject({ outcome: "awaiting_confirmation", usage: { model_calls: 2 } });
  expect(first.tools).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
  expect(first.reply).toContain("1 × Mysore Masala Dosa: ₹343");
  expect(first.reply).toContain("Total: ₹343");
  expect(first.reply).toContain("yes");
  expect(await c.orders()).toHaveLength(0);

  expect((await c.say("make it two")).reply).toContain("Total: ₹686");
  const swapped = await c.say("swap it for something cheaper");
  // The swap keeps the quantity of two.
  expect(swapped.reply).toContain("Total: ₹572");
  expect((await c.history()).awaiting_confirmation).toBe(true);

  const placed = await c.say("yes");
  expect(placed).toMatchObject({
    outcome: "order_placed",
    tools: ["place_order"],
    usage: { model_calls: 0 },
  });
  expect(await c.orders()).toMatchObject([{ total: 572, items: [{ dish_id: "D0005", quantity: 2 }] }]);

  expect((await c.say("where is it?")).tools).toEqual(["track_order"]);
  expect((await c.say("cancel it")).outcome).toBe("awaiting_cancellation");
  expect(await c.orders()).toMatchObject([{ status: "PLACED" }]);
  expect(await c.say("yes")).toMatchObject({ tools: ["cancel_order"], usage: { model_calls: 0 } });
  expect(await c.orders()).toMatchObject([{ status: "CANCELLED" }]);
});

describe("'make it two' without a dish before it", () => {
  const search = { calls: [{ name: "search_restaurants", arguments: { query: "dosa" } }] };

  it.each([
    ["make it two", "Which dish do you mean?"],
    ["isko do kar do", "Kaunsi dish?"],
    ["इसे दो कर दो", "कौन सी डिश?"],
  ])("answers %j with a question and does nothing else", async (text, question) => {
    const c = await chat(t, []);
    const r = await c.say(text);
    expect(r).toMatchObject({ outcome: "replied", tools: [], usage: { model_calls: 0 } });
    expect(r.reply).toContain(question);
    expect((await c.cart()).items).toEqual([]);
  });

  it("asks also after a request that named no food, and the answer goes to the model", async () => {
    const c = await chat(t, [{ calls: [add("D0001", 2), preview] }]);
    await c.say("something nice");
    expect((await c.say("make it two")).usage.model_calls).toBe(0);
    expect((await c.say("two mysore masala dosas")).reply).toContain("2 × Mysore Masala Dosa");
  });

  it("changes a dish that the user put into the cart on the page", async () => {
    const c = await chat(t, [{ calls: [add("D0001", 2, "set"), preview] }]);
    const added = await c.request("/api/cart/items", {
      method: "POST",
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    expect(added.status).toBeLessThan(300);
    expect((await c.say("make it two")).reply).toContain("2 × Mysore Masala Dosa");
  });

  it("leaves it to the model once dishes were offered or a dish was asked for", async () => {
    const offered = await chat(t, [
      search,
      { text: "How about the Mysore Masala Dosa?" },
      { text: "Two of it?" },
    ]);
    await offered.say("a dosa please");
    expect((await offered.say("make it two")).usage.model_calls).toBe(1);
    const asked = await chat(t, [{ text: "Which size would you like?" }, { text: "Two, and which size?" }]);
    await asked.say("a masala dosa please");
    expect((await asked.say("make it two")).usage.model_calls).toBe(1);
  });
});

it("reads only the newest turns of a long chat, and goes on after old ones are removed", async () => {
  const { conversationTurns: table } = schema;
  const c = await chat(t, [{ text: "Hello again." }, { text: "And again." }]);
  const inChat = eq(table.conversationId, c.conversation_id);
  await t.ctx.db.insert(table).values(
    Array.from({ length: 30 }, (_, position) => ({
      conversationId: c.conversation_id,
      position,
      userText: `message ${position}`,
      reply: "ok",
      messages: [
        { role: "user", text: `message ${position}` },
        { role: "assistant", text: "ok", toolCalls: [] },
      ],
      trace: [],
    })),
  );
  const all = await t.ctx.db.select().from(table).where(inChat).orderBy(asc(table.position));
  const recent = await recentTurns(t.ctx.db, c.conversation_id);
  expect(recent.map((x) => x.position)).toEqual(Array.from({ length: 18 }, (_, i) => i + 12));
  // The model is sent the same as when every turn was read.
  expect(historyFor(recent)).toEqual(historyFor(all));
  expect(summaryFor(recent)).toBe(summaryFor(all));

  await c.say("hi");
  expect((await c.history()).turns).toHaveLength(31);
  await t.ctx.db.delete(table).where(and(inChat, lt(table.position, 25)));
  await c.say("hi again");
  expect((await c.history()).turns.map((x) => x.user)).toEqual([
    ...[25, 26, 27, 28, 29].map((n) => `message ${n}`),
    "hi",
    "hi again",
  ]);
});

it("keeps the conversation and a waiting preview across a restart", async () => {
  const c = await chat(t, [{ calls: [add("D0001"), preview] }]);
  await c.say("a dosa");
  const again = createApp(t.ctx, { clientKey: () => "", allowedHosts: [], llm: c.llm });
  const headers = { Authorization: `Bearer ${c.token}` };
  const url = `/api/genie/conversations/${c.conversation_id}`;
  expect(await (await again.request(url, { headers })).json()).toMatchObject({
    awaiting_confirmation: true,
    turns: [
      {
        user: "a dosa",
        trace: [
          { tool: "add_to_cart", ok: true },
          { tool: "preview_order", ok: true },
        ],
      },
    ],
  });
  const body = JSON.stringify({ text: "yes" });
  const answer = await again.request(`${url}/messages`, { method: "POST", headers, body });
  expect(await answer.text()).toContain('"outcome":"order_placed"');
});

it("sends the model earlier turns, the profile and only the tools it may use", async () => {
  const c = await chat(t, [{ text: "What would you like?" }, { text: "Okay." }], {
    diet: "jain",
    allergens: ["gluten"],
    budget: 450,
  });
  await c.say("what do you have?");
  await c.say("a dosa");
  const request = c.llm.requests[1]!;
  expect(request.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  for (const part of ["jain", "gluten", "₹450", "Bengaluru"]) expect(request.system).toContain(part);
  expect(request.tools.map((x) => x.name)).toEqual([
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "track_order",
    "cancel_order",
  ]);
});

it("never sends the street address, the token or a confirmation id to the provider", async () => {
  const c = await chat(t, [{ calls: [add("D0001"), preview] }, { text: "Sure." }]);
  const shown = await c.say("a dosa");
  expect(shown.reply).toContain("city reference point");
  expect(JSON.stringify(shown.events)).not.toContain("confirmation_id");
  await c.say("is it spicy?");
  const sent = JSON.stringify(c.llm.requests);
  expect(sent).toContain("Total: ₹343");
  expect(sent).not.toMatch(/reference point|"confirmation_id"|"lat"/);
  expect(sent).not.toContain(c.token);
});

describe("when the model fails", () => {
  it("says so, keeps the cart and lets the user continue", async () => {
    const c = await chat(t, [
      { calls: [add("D0001")] },
      new LlmError("fake", "quota_exhausted", "used up"),
      { calls: [preview] },
    ]);
    const failed = await c.say("a dosa");
    expect(failed).toMatchObject({ outcome: "model_failed", tools: ["add_to_cart", "view_cart"] });
    expect(failed.reply).toContain("Nothing was ordered");
    expect((await c.cart()).items).toHaveLength(1);
    expect((await c.say("try again")).outcome).toBe("awaiting_confirmation");
    expect(await c.orders()).toHaveLength(0);
  });
  it("stops after the step limit", async () => {
    const c = await chat(
      t,
      Array.from({ length: 9 }, () => ({ calls: [{ name: "view_cart" }] })),
    );
    expect(await c.say("loop")).toMatchObject({ outcome: "step_limit", usage: { model_calls: 8 } });
  });
  it("answers 503 without a configured model, and the rest still works", async () => {
    const app = createApp(t.ctx, { clientKey: () => "", allowedHosts: [] });
    const { token } = await chat(t, []);
    const headers = { Authorization: `Bearer ${token}` };
    const response = await app.request("/api/genie/conversations", { method: "POST", headers });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "GENIE_UNAVAILABLE" } });
    expect((await app.request("/api/cart", { headers })).status).toBe(200);
  });
});

it("limits messages for each user", async () => {
  const c = await chat(
    t,
    Array.from({ length: 12 }, () => ({ text: "Hi." })),
  );
  const statuses = [];
  for (let i = 0; i < 10; i++) {
    const response = await c.post("hi");
    await response.text();
    statuses.push(response.status);
  }
  // Creating the conversation counts as well.
  expect(statuses).toEqual([...Array.from({ length: 9 }, () => 200), 429]);
});
