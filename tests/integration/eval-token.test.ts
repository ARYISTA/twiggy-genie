import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DIETS } from "@twiggy/contracts";
import { authenticate, getProfile, schema } from "../../packages/commerce/src/index.ts";
import { createTestServer, type TestServer } from "../support/mcp-client.ts";

let s: TestServer;
beforeAll(async () => {
  s = await createTestServer();
});
afterAll(() => s?.stop());

// The example from the brief, sent as written.
const brief = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };

describe("POST /api/eval/token", () => {
  it("returns only a token", async () => {
    const response = await s.requestToken(brief);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = (await response.json()) as object;
    expect(Object.keys(body)).toEqual(["token"]);
    expect(body).toEqual({ token: expect.stringMatching(/^twg_[\w-]{43}$/) as string });
  });

  it.each(DIETS)("stores the profile for diet %s, and /mcp accepts the token", async (diet) => {
    const token = await s.newToken({ ...brief, diet });
    const { userId } = await authenticate(s.ctx, token);
    expect(await getProfile(s.ctx, userId)).toMatchObject({
      diet,
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
      addresses: [{ city: "Bengaluru", is_default: true }],
    });
    const mcp = await s.connect(token);
    expect(await mcp.call("view_cart")).toMatchObject({ items: [], budget: 500 });
  });

  it("creates a fresh, isolated user for every call, also in parallel", async () => {
    const before = await s.ctx.db.$count(schema.users);
    const tokens = await Promise.all(Array.from({ length: 5 }, () => s.newToken(brief)));
    const ids = await Promise.all(tokens.map(async (token) => (await authenticate(s.ctx, token)).userId));
    expect(new Set(tokens).size).toBe(5);
    expect(new Set(ids).size).toBe(5);
    expect(await s.ctx.db.$count(schema.users)).toBe(before + 5);
    const [first, second] = await Promise.all([s.connect(tokens[0]!), s.connect(tokens[1]!)]);
    await first.call("add_to_cart", { dish_id: "D0001" });
    expect((await second.call("view_cart")).items).toEqual([]);
  });

  it("works in every city and without a budget", async () => {
    for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
      const mcp = await s.newClient({ city, budget: undefined });
      expect(await mcp.call("search_restaurants")).toMatchObject({
        deliver_to: { city, location: "saved_address" },
      });
      expect((await mcp.call("view_cart")).budget).toBeNull();
    }
  });

  it.each([
    ["an unknown diet", { ...brief, diet: "vegan" }],
    ["no diet", { ...brief, diet: undefined }],
    ["no allergens field, because guessing would be unsafe", { ...brief, allergens: undefined }],
    ["allergens that are not a list", { ...brief, allergens: "peanut" }],
    ["an unknown city", { ...brief, city: "Atlantis" }],
    ["a negative budget", { ...brief, budget: -1 }],
  ])("rejects %s", async (_label, body) => {
    const before = await s.ctx.db.$count(schema.users);
    const response = await s.requestToken(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    expect(await s.ctx.db.$count(schema.users)).toBe(before);
  });
});
