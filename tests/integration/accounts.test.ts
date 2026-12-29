import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addAddress,
  authenticate,
  getProfile,
  logIn,
  logOut,
  schema,
  signUp,
  updateProfile,
} from "../../packages/commerce/src/index.ts";
import { createTestCommerce, expectError, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const password = "correct horse battery";
const account = (email: string) => ({
  email,
  password,
  diet: "veg" as const,
  allergens: [],
  city: "Pune" as const,
});
const home = { label: "Home", line: "FC Road", city: "Pune" as const, lat: 18.52, lng: 73.84 };

describe("sign-up and login", () => {
  it("creates an account with profile and address, and logs in whatever the email's case", async () => {
    await signUp(t.ctx, { ...account("Asha@Example.com"), budget: 500, address: home });
    const { userId } = await authenticate(
      t.ctx,
      (await logIn(t.ctx, { email: "asha@example.COM", password })).token,
    );
    expect(await getProfile(t.ctx, userId)).toMatchObject({
      email: "asha@example.com",
      diet: "veg",
      budget: 500,
      addresses: [{ ...home, is_default: true }],
    });
  });
  it("stores neither the password nor the token", async () => {
    const { token } = await signUp(t.ctx, account("stored@example.com"));
    const [user] = await t.ctx.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, "stored@example.com"));
    const [row] = await t.ctx.db
      .select()
      .from(schema.accessTokens)
      .where(eq(schema.accessTokens.userId, user!.id));
    expect(user!.passwordHash).toMatch(/^scrypt\$/);
    expect(JSON.stringify([user, row])).not.toContain(password);
    expect(JSON.stringify([user, row])).not.toContain(token);
  });
  it("allows one account per email, even for parallel requests", async () => {
    const results = await Promise.allSettled([
      signUp(t.ctx, account("race@example.com")),
      signUp(t.ctx, account("RACE@example.com")),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expectError(signUp(t.ctx, account("race@example.com")), "EMAIL_TAKEN");
  });
  it("gives the same error for a wrong password and an unknown email", async () => {
    await signUp(t.ctx, account("login@example.com"));
    const wrong = await expectError(
      logIn(t.ctx, { email: "login@example.com", password: "nope" }),
      "UNAUTHENTICATED",
    );
    const unknown = await expectError(logIn(t.ctx, { email: "x@example.com", password }), "UNAUTHENTICATED");
    expect(unknown.message).toBe(wrong.message);
  });
  it("rejects unknown, logged-out and expired tokens", async () => {
    const first = await signUp(t.ctx, account("tokens@example.com"));
    await expectError(authenticate(t.ctx, "twg_unknown"), "UNAUTHENTICATED");
    await logOut(t.ctx, first.token);
    await expectError(authenticate(t.ctx, first.token), "UNAUTHENTICATED");
    const second = await logIn(t.ctx, { email: "tokens@example.com", password });
    const weekLater = { ...t.ctx, now: () => new Date(second.expires_at) };
    await expectError(authenticate(weekLater, second.token), "UNAUTHENTICATED");
  });
});

describe("profile", () => {
  it("changes only the fields sent, and can remove the budget", async () => {
    const userId = await t.newUser({ diet: "jain", allergens: ["peanut"], budget: 400 });
    expect(await updateProfile(t.ctx, userId, { budget: 900 })).toMatchObject({
      diet: "jain",
      allergens: ["peanut"],
      budget: 900,
    });
    expect((await updateProfile(t.ctx, userId, { budget: null })).budget).toBeNull();
  });
  it("says which allergies cannot be verified", async () => {
    const userId = await t.newUser({ allergens: ["milk", "sesame"] });
    expect((await getProfile(t.ctx, userId)).unverifiable_allergens).toEqual(["sesame"]);
  });
  it("keeps one default address and rejects coordinates outside the city", async () => {
    const userId = await t.newUser({ city: "Pune" });
    await addAddress(t.ctx, userId, home);
    const { addresses } = await getProfile(t.ctx, userId);
    expect(addresses.map((a) => [a.label, a.is_default])).toEqual([
      ["Evaluation reference point", false],
      ["Home", true],
    ]);
    await expectError(addAddress(t.ctx, userId, { ...home, city: "Delhi" }), "ADDRESS_OUTSIDE_CITY");
  });
});
