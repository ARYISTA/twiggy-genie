import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cartSchema,
  errorResponseSchema,
  menuResultSchema,
  orderSchema,
  placeOrderResultSchema,
  previewSchema,
  profileSchema,
  searchResultSchema,
  sessionSchema,
} from "@twiggy/contracts";
import { createApp } from "../../apps/server/src/app.ts";
import { createEvalUser } from "../../packages/commerce/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  t = await createTestCommerce();
  app = createApp(t.ctx, {
    clientKey: (c) => c.req.header("x-test-client") ?? "test",
    allowedHosts: ["localhost"],
  });
});
afterAll(() => t?.drop());

async function call(method: string, path: string, token?: string, body?: unknown, headers: object = {}) {
  const response = await app.request(path, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: (text ? JSON.parse(text) : null) as unknown,
  };
}
const errorOf = (r: { status: number; body: unknown }) => [
  r.status,
  errorResponseSchema.parse(r.body).error.code,
];
const newToken = async () =>
  (await createEvalUser(t.ctx, { diet: "nonveg", allergens: [], city: "Bengaluru" })).token;

it("runs a full order over HTTP, and every response matches the shared contract", async () => {
  const signup = await call("POST", "/api/auth/signup", undefined, {
    email: "flow@example.com",
    password: "long enough password",
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 800,
    address: { label: "Home", line: "MG Road", city: "Bengaluru", lat: 12.975, lng: 77.606 },
  });
  expect(signup.status).toBe(201);
  const { token } = sessionSchema.parse(signup.body);
  expect(profileSchema.parse((await call("GET", "/api/profile", token)).body)).toMatchObject({ budget: 800 });

  const found = await call(
    "GET",
    "/api/restaurants?min_spice=4&max_price=400&veg_only=true&exclude_allergens=dairy",
    token,
  );
  expect(searchResultSchema.parse(found.body).total).toBeGreaterThan(0);
  expect(
    menuResultSchema.parse((await call("GET", "/api/restaurants/R001/menu", token)).body).dishes,
  ).toHaveLength(25);

  const added = await call("POST", "/api/cart/items", token, { dish_id: "D0001" });
  expect(cartSchema.parse(added.body).total).toBe(343);
  await call("POST", "/api/cart/items", token, { dish_id: "D0001", quantity: 2, mode: "set" });
  expect(cartSchema.parse((await call("GET", "/api/cart", token)).body).total).toBe(686);

  const preview = previewSchema.parse((await call("POST", "/api/orders/preview", token)).body);
  const placed = await call("POST", "/api/orders", token, { confirmation_id: preview.confirmation_id });
  expect(placed.status).toBe(201);
  const result = placeOrderResultSchema.parse(placed.body);
  if (result.result !== "ORDER_PLACED") throw new Error("not placed");
  const path = `/api/orders/${result.order.order_id}`;
  expect(orderSchema.parse((await call("GET", path, token)).body).status).toBe("PLACED");
  expect(orderSchema.parse((await call("POST", `${path}/cancel`, token)).body).status).toBe("CANCELLED");
  expect((await call("GET", "/api/orders", token)).body).toMatchObject({ orders: [{ status: "CANCELLED" }] });

  expect((await call("POST", "/api/auth/logout", token)).status).toBe(204);
  expect(errorOf(await call("GET", "/api/cart", token))).toEqual([401, "UNAUTHENTICATED"]);
});

it("answers 200 without an order when a second confirmation is needed", async () => {
  const token = await newToken();
  await call("POST", "/api/cart/items", token, { dish_id: "D0001", quantity: 6 });
  const preview = previewSchema.parse((await call("POST", "/api/orders/preview", token)).body);
  const first = await call("POST", "/api/orders", token, { confirmation_id: preview.confirmation_id });
  expect(first).toMatchObject({ status: 200, body: { result: "ADDITIONAL_CONFIRMATION_REQUIRED" } });
  expect((await call("GET", "/api/orders", token)).body).toEqual({ orders: [] });
});

describe("refusals", () => {
  it.each([
    ["GET", "/api/profile"],
    ["PATCH", "/api/profile"],
    ["POST", "/api/profile/addresses"],
    ["GET", "/api/restaurants"],
    ["GET", "/api/restaurants/R001/menu"],
    ["GET", "/api/cart"],
    ["DELETE", "/api/cart"],
    ["POST", "/api/cart/items"],
    ["GET", "/api/orders"],
    ["POST", "/api/orders"],
    ["POST", "/api/orders/preview"],
    ["GET", "/api/orders/x"],
    ["POST", "/api/orders/x/cancel"],
  ])("%s %s needs a valid token", async (method, path) => {
    for (const token of [undefined, "twg_wrong"]) {
      const response = await call(method, path, token);
      expect(errorOf(response)).toEqual([401, "UNAUTHENTICATED"]);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
    }
  });
  it("rejects invalid input with the field name", async () => {
    const token = await newToken();
    const bad = await call("POST", "/api/cart/items", token, { dish_id: "D0001", quantity: -1 });
    expect(errorOf(bad)).toEqual([400, "VALIDATION_FAILED"]);
    expect(bad.body).toMatchObject({ error: { details: { issues: [{ field: "quantity" }] } } });
    for (const [method, path, body] of [
      ["POST", "/api/cart/items", "{not json"],
      ["POST", "/api/cart/items", { dish_id: "D0001", user_id: "someone-else" }],
      ["POST", "/api/orders", { confirmation_id: "yes" }],
      ["PATCH", "/api/profile", {}],
      ["PATCH", "/api/profile", { budget: 0 }],
      ["GET", "/api/restaurants?max_price=cheap", undefined],
      ["GET", "/api/restaurants?veg_only=maybe", undefined],
      ["GET", "/api/restaurants?unknown=1", undefined],
      ["POST", "/api/cart/items", "x".repeat(70_000)],
    ] as const) {
      expect(errorOf(await call(method, path, token, body)), `${method} ${path}`).toEqual([
        400,
        "VALIDATION_FAILED",
      ]);
    }
  });
  it("uses clear status codes for rules and conflicts", async () => {
    const token = await newToken();
    expect(errorOf(await call("POST", "/api/cart/items", token, { dish_id: "D0301" }))).toEqual([
      422,
      "RESTAURANT_CLOSED",
    ]);
    expect(errorOf(await call("POST", "/api/orders/preview", token))).toEqual([422, "CART_EMPTY"]);
    expect(errorOf(await call("GET", "/api/orders/not-a-uuid", token))).toEqual([404, "NOT_FOUND"]);
    expect(errorOf(await call("GET", "/api/nothing", token))).toEqual([404, "NOT_FOUND"]);
    await call("POST", "/api/cart/items", token, { dish_id: "D0001" });
    expect(errorOf(await call("POST", "/api/cart/items", token, { dish_id: "D0451" }))).toEqual([
      409,
      "CART_HAS_OTHER_RESTAURANT",
    ]);
  });
  it("treats SQL in a search as plain text", async () => {
    const query = encodeURIComponent("'; drop table orders; --");
    const response = await call("GET", `/api/restaurants?query=${query}`, await newToken());
    expect(response).toMatchObject({ status: 200, body: { total: 0 } });
  });
  it("limits login attempts per client", async () => {
    // An invalid body still counts as an attempt, and skips the deliberately slow password hash.
    const attempt = (client: string) =>
      call("POST", "/api/auth/login", undefined, {}, { "x-test-client": client });
    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push((await attempt("attacker")).status);
    expect(statuses.slice(0, 20).every((s) => s === 400)).toBe(true);
    expect(statuses[20]).toBe(429);
    expect((await attempt("someone-else")).status).toBe(400);
    t.advance(1);
    expect((await attempt("attacker")).status).toBe(400);
  });
  it("hides internal errors", async () => {
    const broken = createApp(
      {
        ...t.ctx,
        db: {
          select: () => {
            throw new Error("secret host");
          },
        } as never,
      },
      { clientKey: () => "", allowedHosts: [] },
    );
    const log = console.error;
    console.error = () => undefined;
    const response = await broken.request("/api/cart", { headers: { Authorization: "Bearer x" } });
    console.error = log;
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret host");
  });
});
