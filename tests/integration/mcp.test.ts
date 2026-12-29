import { Client as V1Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as V1Transport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accountSchema,
  cartSchema,
  menuResultSchema,
  orderSchema,
  placeOrderResultSchema,
  previewSchema,
  searchResultSchema,
} from "@twiggy/contracts";
import { authenticate, getProfile } from "../../packages/commerce/src/index.ts";
import { createTestServer, type Era, type TestServer } from "../support/mcp-client.ts";

let s: TestServer;
beforeAll(async () => {
  s = await createTestServer();
});
afterAll(() => s?.stop());

const TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
  "get_account",
];

describe("tool list", () => {
  it.each<Era>(["modern", "legacy"])(
    "offers the eight tools of the brief and get_account to a %s client",
    async (era) => {
      const { tools } = await (await s.newClient({}, era)).client.listTools();
      expect(tools.map((t) => t.name)).toEqual(TOOLS);
    },
  );
  it("gives every tool a strict input schema, an output schema and a description", async () => {
    const { tools } = await (await s.newClient()).client.listTools();
    for (const tool of tools) {
      expect(tool.description!.length, tool.name).toBeGreaterThan(40);
      expect(tool.inputSchema, tool.name).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.outputSchema, tool.name).toMatchObject({ type: "object" });
      expect(Object.keys(tool.inputSchema.properties ?? {}).join(), tool.name).not.toMatch(
        /user|token|budget/,
      );
    }
  });
  it("is short, and still says what an argument may be", async () => {
    const { tools } = await (await s.newClient()).client.listTools();
    const text = JSON.stringify(tools);
    expect(text.length).toBeLessThan(27_000);
    expect(text).not.toContain(String(Number.MAX_SAFE_INTEGER));
    const input = (name: string) => tools.find((t) => t.name === name)!.inputSchema.properties;
    expect(input("add_to_cart")).toMatchObject({
      dish_id: { pattern: "^D\\d{4}$" },
      quantity: { type: "integer", minimum: 0, maximum: 50 },
      expected_cart: { required: ["cart_id", "version"], additionalProperties: false },
    });
    expect(input("track_order")).toMatchObject({ order_id: { type: "string", format: "uuid" } });
    // Fields may have the names of keywords.
    const order = tools.find((t) => t.name === "track_order")!.outputSchema;
    expect(order).toMatchObject({ properties: { items: { type: "array" } } });
  });
  it("keeps the published input and output schemas stable", async () => {
    const { tools } = await (await s.newClient()).client.listTools();
    const summary = tools.map((t) => ({
      name: t.name,
      input: Object.keys(t.inputSchema.properties ?? {}),
      required: t.inputSchema.required ?? [],
      output: Object.keys(t.outputSchema?.properties ?? {}),
      annotations: t.annotations,
    }));
    expect(summary).toMatchSnapshot();
  });
});

it.each<Era>(["modern", "legacy"])(
  "completes an order with the eight tools of the brief as a %s client",
  async (era) => {
    const mcp = await s.newClient({ diet: "veg", allergens: ["peanut"], budget: 1500 }, era);
    const found = searchResultSchema.parse(
      await mcp.call("search_restaurants", { min_spice: 4, max_price: 300, max_eta_minutes: 30 }),
    );
    expect(found.total).toBeGreaterThan(0);
    const menu = menuResultSchema.parse(await mcp.call("get_menu", { restaurant_id: "R001" }));
    expect(menu.dishes).toHaveLength(25);

    await mcp.call("add_to_cart", { dish_id: "D0001" });
    const two = cartSchema.parse(
      await mcp.call("add_to_cart", { dish_id: "D0001", quantity: 2, mode: "set" }),
    );
    expect(cartSchema.parse(await mcp.call("view_cart"))).toEqual(two);
    expect(two.total).toBe(686);

    const preview = previewSchema.parse(await mcp.call("preview_order"));
    const placed = placeOrderResultSchema.parse(
      await mcp.call("place_order", { confirmation_id: preview.confirmation_id }),
    );
    if (placed.result !== "ORDER_PLACED") throw new Error("not placed");
    const { order_id } = placed.order;
    expect(orderSchema.parse(await mcp.call("track_order", { order_id })).status).toBe("PLACED");
    expect((await mcp.call("track_order")).order_id).toBe(order_id);
    expect(orderSchema.parse(await mcp.call("cancel_order", { order_id })).status).toBe("CANCELLED");
  },
);

it("tells a client the addresses, limits and past orders of its own user", async () => {
  const token = await s.newToken({ diet: "veg", allergens: ["peanut", "sesame"], budget: 900 });
  const mcp = await s.connect(token);
  const account = accountSchema.strict().parse(await mcp.call("get_account"));
  expect(account).toMatchObject({
    diet: "veg",
    allergens: ["peanut", "sesame"],
    unverifiable_allergens: ["sesame"],
    budget: 900,
    city: "Bengaluru",
    addresses: [{ is_default: true }],
    recent_orders: [],
  });
  expect(JSON.stringify(account)).not.toMatch(/email|"lat"|"lng"/);
});

it("lets a client order to another saved address and find the order again", async () => {
  const token = await s.newToken();
  const mcp = await s.connect(token);
  const first = accountSchema.parse(await mcp.call("get_account")).addresses[0]!;
  // A new address becomes the default, so the first one can only be used by its id.
  const { addresses } = await getProfile(s.ctx, (await authenticate(s.ctx, token)).userId);
  const { id: _, is_default: __, ...place } = addresses[0]!;
  const added = await fetch(`${s.origin}/api/profile/addresses`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...place, label: "Work", line: "1 New Street" }),
  });
  expect(added.status).toBe(201);
  const known = accountSchema.parse(await mcp.call("get_account")).addresses;
  expect(known.map((a) => [a.label, a.is_default])).toEqual([
    [first.label, false],
    ["Work", true],
  ]);
  await mcp.call("add_to_cart", { dish_id: "D0001" });
  const preview = previewSchema.parse(await mcp.call("preview_order", { address_id: first.id }));
  expect(preview.address.line).toBe(first.line);
  await mcp.call("place_order", { confirmation_id: preview.confirmation_id });
  const { recent_orders } = accountSchema.parse(await mcp.call("get_account"));
  expect(recent_orders).toMatchObject([
    { status: "PLACED", total: 343, items: [{ name: "Mysore Masala Dosa", quantity: 1 }] },
  ]);
  const { order_id } = recent_orders[0]!;
  expect((await mcp.call("track_order", { order_id })).order_id).toBe(order_id);
  // Another user sees none of it.
  const other = accountSchema.parse(await (await s.newClient()).call("get_account"));
  expect(other.recent_orders).toEqual([]);
  expect(other.addresses.map((a) => a.id)).not.toContain(first.id);
});

it("serves a client built on the older SDK v1", async () => {
  const headers = { Authorization: `Bearer ${await s.newToken()}` };
  const client = new V1Client({ name: "v1", version: "0.0.0" });
  const transport = new V1Transport(new URL(`${s.origin}/mcp`), { requestInit: { headers } });
  await client.connect(transport);
  expect((await client.listTools()).tools.map((t) => t.name)).toEqual(TOOLS);
  const added = await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } });
  expect(added.structuredContent).toMatchObject({ total: 343 });
  await client.close();
});

describe("REST and MCP make the same decisions", () => {
  it.each([
    ["D0001", { diet: "veg" }],
    ["D0002", { diet: "veg" }],
    ["D0003", { allergens: ["gluten"] }],
    ["D0001", { allergens: ["sesame"] }],
    ["D0001", { city: "Pune" }],
    ["D0301", {}],
    ["D9999", {}],
  ])("adding %s for %j", async (dish_id, profile) => {
    const [restToken, mcpToken] = [await s.newToken(profile), await s.newToken(profile)];
    const response = await fetch(`${s.origin}/api/cart/items`, {
      method: "POST",
      headers: { Authorization: `Bearer ${restToken}` },
      body: JSON.stringify({ dish_id }),
    });
    const rest = (await response.json()) as Record<string, unknown>;
    const result = await (await s.connect(mcpToken)).raw("add_to_cart", { dish_id });
    const [first] = result.content;
    const mcp = JSON.parse(first?.type === "text" ? first.text : "") as Record<string, unknown>;
    expect(result.isError ?? false).toBe(!response.ok);
    if (response.ok) expect({ ...mcp, cart_id: "" }).toEqual({ ...rest, cart_id: "" });
    else expect(mcp).toEqual(rest);
  });
});

it("repeats structured content as text for clients that only read text", async () => {
  const result = await (await s.newClient()).raw("view_cart");
  const [first] = result.content;
  expect(JSON.parse(first?.type === "text" ? first.text : "")).toEqual(result.structuredContent);
});

describe("invalid arguments", () => {
  it.each([
    ["search_restaurants", { max_price: "cheap" }],
    ["search_restaurants", { min_spice: 9 }],
    ["search_restaurants", { city: "Atlantis" }],
    ["get_menu", {}],
    ["get_menu", { restaurant_id: "1" }],
    ["add_to_cart", {}],
    ["add_to_cart", { dish_id: "D0001", quantity: -1 }],
    ["add_to_cart", { dish_id: "D0001", quantity: 1.5 }],
    ["add_to_cart", { dish_id: "D0001", user_id: "someone" }],
    ["view_cart", { user_id: "someone" }],
    ["preview_order", { address: "221B Baker Street" }],
    ["preview_order", { budget: 99999 }],
    ["place_order", {}],
    ["place_order", { confirmation_id: "yes" }],
    ["track_order", { order_id: "latest" }],
    ["cancel_order", {}],
  ])("%s refuses %j", async (name, args) => {
    const mcp = await s.newClient();
    const failed = await mcp.raw(name, args).then(
      (r) => r.isError === true,
      () => true,
    );
    expect(failed).toBe(true);
    expect((await mcp.call("view_cart")).items).toEqual([]);
  });
  it("reports unknown restaurants and dishes", async () => {
    const mcp = await s.newClient();
    await mcp.refused("get_menu", { restaurant_id: "R999" }, "NOT_FOUND");
    await mcp.refused("add_to_cart", { dish_id: "D9999" }, "NOT_FOUND");
    await mcp.refused("track_order", {}, "NOT_FOUND");
  });
});
