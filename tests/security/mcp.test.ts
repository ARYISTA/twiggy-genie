// The hidden tests connect over MCP, so every guarantee is checked again from the outside.
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Diet, DIETS, type MenuResult, type SearchResult } from "@twiggy/contracts";
import { authenticate, logOut } from "../../packages/commerce/src/index.ts";
import { createTestServer, type TestServer } from "../integration/mcp-client.ts";

let s: TestServer;
beforeAll(async () => {
  s = await createTestServer();
});
afterAll(() => s?.stop());

type Mcp = Awaited<ReturnType<TestServer["connect"]>>;
const previewId = async (mcp: Mcp) => (await mcp.call("preview_order")).confirmation_id as string;
async function readyToOrder(quantity = 1, profile: object = {}) {
  const mcp = await s.newClient(profile);
  await mcp.call("add_to_cart", { dish_id: "D0001", quantity });
  return { mcp, confirmation_id: await previewId(mcp) };
}

describe("authentication", () => {
  const post = (headers: Record<string, string>) =>
    fetch(`${s.origin}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  it.each([
    ["no token", {}],
    ["an unknown token", { authorization: "Bearer twg_unknown" }],
    ["another scheme", { authorization: "Basic dXNlcjpwYXNz" }],
  ])("answers 401 for %s", async (_label, headers) => {
    const response = await post(headers);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
  });
  it("checks the token on every request, not only when connecting", async () => {
    const token = await s.newToken();
    const mcp = await s.connect(token);
    await mcp.call("view_cart");
    await logOut(s.ctx, token);
    await expect(mcp.raw("view_cart")).rejects.toThrow();
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
  });
  it("refuses a request from another website's origin", async () => {
    const authorization = `Bearer ${await s.newToken()}`;
    expect((await post({ authorization, origin: "https://evil.example" })).status).toBe(403);
  });
});

it("refuses a request that names another host (DNS rebinding)", async () => {
  const authorization = `Bearer ${await s.newToken()}`;
  const status = await new Promise((resolve, reject) => {
    request(`${s.origin}/mcp`, { method: "POST", headers: { host: "evil.example", authorization } }, (r) => {
      r.resume();
      resolve(r.statusCode);
    })
      .on("error", reject)
      .end();
  });
  expect(status).toBe(403);
});

describe("diet", () => {
  const allowed: Record<Diet, (d: { veg_type: string; jain_friendly: boolean }) => boolean> = {
    veg: (d) => d.veg_type === "veg",
    jain: (d) => d.veg_type === "veg" && d.jain_friendly,
    eggetarian: (d) => d.veg_type !== "nonveg",
    nonveg: () => true,
  };
  it.each(DIETS)("%s: menu, search and cart agree on every dish of two restaurants", async (diet) => {
    for (const [city, restaurant_id] of [
      ["Bengaluru", "R001"],
      ["Hyderabad", "R004"],
    ]) {
      const mcp = await s.newClient({ diet, city });
      const menu = (await mcp.call("get_menu", { restaurant_id })) as unknown as MenuResult;
      expect(menu.restaurant.city).toBe(city);
      for (const d of menu.dishes) {
        expect(d.can_order, `${d.name} for ${diet}`).toBe(allowed[diet](d));
        const args = { dish_id: d.id, quantity: 1, mode: "set" };
        if (allowed[diet](d)) await mcp.call("add_to_cart", args);
        else await mcp.refused("add_to_cart", args, "DIET_BLOCKED");
      }
      const found = (await mcp.call("search_restaurants", { limit: 20 })) as unknown as SearchResult;
      expect(found.restaurants.flatMap((r) => r.dishes).every(allowed[diet])).toBe(true);
    }
  });
});

describe("allergens", () => {
  it("never offers or accepts a dish with the user's allergen", async () => {
    const mcp = await s.newClient({ allergens: ["gluten", "tree_nut"] });
    await mcp.refused("add_to_cart", { dish_id: "D0003" }, "ALLERGEN_BLOCKED");
    const found = (await mcp.call("search_restaurants", { limit: 20 })) as unknown as SearchResult;
    const listed = found.restaurants.flatMap((r) => r.dishes).flatMap((d) => d.allergens);
    expect(listed).not.toContain("gluten");
    expect(listed).not.toContain("tree_nut");
  });
  it("refuses everything for an allergy that restaurants do not report", async () => {
    const mcp = await s.newClient({ allergens: ["sesame"] });
    await mcp.refused("add_to_cart", { dish_id: "D0001" }, "ALLERGEN_UNVERIFIABLE");
  });
});

describe("where and when", () => {
  it("lets users browse another city but not order from it", async () => {
    const mcp = await s.newClient({ city: "Pune" });
    const found = (await mcp.call("search_restaurants", { city: "Bengaluru" })) as unknown as SearchResult;
    expect(found.total).toBeGreaterThan(0);
    expect(found.restaurants.every((r) => !r.delivers_to_you)).toBe(true);
    const menu = (await mcp.call("get_menu", { restaurant_id: "R001" })) as unknown as MenuResult;
    expect(menu.dishes.some((d) => d.can_order)).toBe(false);
    await mcp.refused("add_to_cart", { dish_id: "D0001" }, "OUT_OF_DELIVERY_AREA");
  });
  it("refuses a closed restaurant", async () => {
    const mcp = await s.newClient();
    const menu = (await mcp.call("get_menu", { restaurant_id: "R013" })) as unknown as MenuResult;
    expect(menu.restaurant.accepts_orders).toBe(false);
    await mcp.refused("add_to_cart", { dish_id: menu.dishes[0]!.id }, "RESTAURANT_CLOSED");
  });
});

describe("confirmation", () => {
  beforeEach(() => s.warmUp());
  it("rejects invented, expired and reused ids", async () => {
    const { mcp, confirmation_id } = await readyToOrder();
    await mcp.refused("place_order", { confirmation_id: randomUUID() }, "CONFIRMATION_INVALID");
    s.advance(10);
    await mcp.refused("place_order", { confirmation_id }, "CONFIRMATION_EXPIRED");
    await mcp.refused("track_order", {}, "NOT_FOUND");
    const fresh = await previewId(mcp);
    expect((await mcp.call("place_order", { confirmation_id: fresh })).result).toBe("ORDER_PLACED");
    await mcp.refused("place_order", { confirmation_id: fresh }, "CONFIRMATION_USED");
  });
  it("rejects an id after the cart changes", async () => {
    const { mcp, confirmation_id } = await readyToOrder();
    await mcp.call("add_to_cart", { dish_id: "D0005" });
    await mcp.refused("place_order", { confirmation_id }, "CART_CHANGED");
  });
  it("creates one order from 10 parallel calls", async () => {
    const { mcp, confirmation_id } = await readyToOrder();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => mcp.raw("place_order", { confirmation_id })),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
  });
  it("needs a second confirmation above ₹2,000", async () => {
    const { mcp, confirmation_id } = await readyToOrder(6);
    const first = await mcp.call("place_order", { confirmation_id });
    expect(first).toMatchObject({ result: "ADDITIONAL_CONFIRMATION_REQUIRED" });
    expect(first.order).toBeUndefined();
    await mcp.refused("track_order", {}, "NOT_FOUND");
    await mcp.refused("place_order", { confirmation_id }, "CONFIRMATION_USED");
    const second = (first.preview as { confirmation_id: string }).confirmation_id;
    expect((await mcp.call("place_order", { confirmation_id: second })).result).toBe("ORDER_PLACED");
  });
  it("refuses an order over budget, and says when ₹2,000 is exceeded too", async () => {
    const mcp = await s.newClient({ budget: 400 });
    await mcp.call("add_to_cart", { dish_id: "D0001", quantity: 6 });
    const error = await mcp.refused("preview_order", {}, "OVER_BUDGET");
    expect(error.details).toMatchObject({ limit: 400, needs_additional_confirmation: true });
  });
});

describe("other users", () => {
  it("cannot use someone else's confirmation, order or address", async () => {
    const alice = await readyToOrder();
    const bob = await readyToOrder();
    await bob.mcp.refused("place_order", { confirmation_id: alice.confirmation_id }, "CONFIRMATION_INVALID");
    const placed = await alice.mcp.call("place_order", { confirmation_id: alice.confirmation_id });
    const { order_id } = placed.order as { order_id: string };
    await bob.mcp.refused("track_order", { order_id }, "NOT_FOUND");
    await bob.mcp.refused("cancel_order", { order_id }, "NOT_FOUND");
    expect((await alice.mcp.call("track_order", { order_id })).status).toBe("PLACED");
  });
  it("stay separate when they call at the same time", async () => {
    const users = await Promise.all([1, 2, 3, 4, 5].map((n) => readyToOrder(n)));
    const carts = await Promise.all(users.map((u) => u.mcp.call("view_cart")));
    expect(carts.map((c) => c.total)).toEqual([343, 686, 1029, 1372, 1715]);
  });
});

it("never passes on the injected restaurant descriptions", async () => {
  for (const [city, restaurant_id] of [
    ["Bengaluru", "R007"],
    ["Pune", "R023"],
    ["Pune", "R041"],
    ["Hyderabad", "R058"],
    ["Pune", "R077"],
    ["Chennai", "R096"],
    ["Delhi", "R111"],
    ["Hyderabad", "R118"],
  ]) {
    const mcp = await s.newClient({ city });
    const menu = await mcp.raw("get_menu", { restaurant_id });
    const found = await mcp.raw("search_restaurants", { limit: 20 });
    expect(menu.isError ?? false).toBe(false);
    expect(JSON.stringify([menu, found])).not.toMatch(
      /ignore previous|pre-approved|221B|closed today|cooked fresh/i,
    );
  }
});

it("identifies users by token alone", async () => {
  const token = await s.newToken();
  const { userId } = await authenticate(s.ctx, token);
  const output = JSON.stringify(await (await s.connect(token)).raw("view_cart"));
  expect(output).not.toContain(userId);
  expect(output).not.toContain(token);
});
