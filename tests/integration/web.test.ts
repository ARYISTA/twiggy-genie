// The customer journey through the web app's own client (apps/web/public/api.js), the real server and the real
// database. Only the language model is scripted.
import { readdirSync, readFileSync } from "node:fs";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GenieEvent, ProfileInput } from "@twiggy/contracts";
import { createApp } from "../../apps/server/src/app.ts";
import { ApiError, createClient, readEvents } from "../../apps/web/public/api.js";
import { CUISINES, food } from "../../apps/web/public/art.js";
import { type FakeStep, fakeProvider } from "../../packages/genie/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const call = (name: string, args: object = {}) => ({ name, arguments: args });
const add = (dish_id: string, quantity = 1) => call("add_to_cart", { dish_id, quantity, mode: "set" });
const preview = call("preview_order");
const DOSA = "D0001";
let people = 0;

function open(script: FakeStep[] = [], genie = true) {
  const app = createApp(t.ctx, {
    clientKey: () => Math.random().toString(),
    allowedHosts: [],
    llm: genie ? fakeProvider(script) : null,
  });
  const visit = (token: string | null = null, onSignedOut?: () => void) =>
    createClient({
      fetch: (path: string, init: RequestInit) => app.request(path, init),
      token,
      ...(onSignedOut && { onSignedOut }),
    });
  return { app, visit };
}
/** Fills in the sign-up form, as the page does. */
async function newCustomer(
  web: ReturnType<ReturnType<typeof open>["visit"]>,
  profile: Partial<ProfileInput> = {},
) {
  const { cities } = await web.options();
  const { name: city, lat, lng } = cities.find((c) => c.name === "Bengaluru")!;
  const email = `customer${++people}@example.com`;
  const password = "a long password";
  const token = await web.signUp({
    ...{ email, password, city, diet: "nonveg", allergens: [], budget: null, ...profile },
    address: { label: "Home", line: "12 Test Road", city, lat, lng },
  });
  return { email, password, token };
}
async function say(web: ReturnType<ReturnType<typeof open>["visit"]>, id: string, text: string) {
  const events: GenieEvent[] = [];
  for await (const event of web.say(id, text)) events.push(event);
  const last = events.at(-1);
  if (last?.type !== "done") throw new Error(JSON.stringify(last));
  return { events, last };
}
const refused = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
};

describe("the complete journey", () => {
  it("goes from sign-up to a tracked and cancelled order", async () => {
    const { visit } = open([
      { calls: [add(DOSA), preview] },
      { calls: [add(DOSA, 2), preview] },
      { calls: [add("D0010")] },
      { text: "Lemon Rice contains peanut, so I left it out." },
    ]);
    const web = visit();
    const { email, password, token } = await newCustomer(web, {
      diet: "veg",
      allergens: ["peanut"],
      budget: 900,
    });
    expect(await web.profile()).toMatchObject({
      email,
      diet: "veg",
      allergens: ["peanut"],
      budget: 900,
      addresses: [{ line: "12 Test Road", is_default: true }],
    });

    const id = await web.startChat();
    const first = await say(web, id, "order a mysore masala dosa");
    // Every tool step is shown while it happens, before the text.
    expect(first.events.map((e) => e.type)).toEqual([
      ...["tool_call", "tool_result", "tool_call", "tool_result", "text", "done"],
    ]);
    expect(first.last).toMatchObject({ outcome: "awaiting_confirmation" });
    expect(await web.cart()).toMatchObject({ total: 343, items: [{ dish_id: DOSA, quantity: 1 }] });
    expect(await web.orders()).toEqual([]);

    expect((await say(web, id, "make it two")).last.reply).toContain("₹686");
    // A reload shows the same conversation, still waiting for the yes.
    const reloaded = visit(token);
    const chat = await reloaded.chat(id);
    expect(chat).toMatchObject({
      awaiting_confirmation: true,
      turns: [{ user: "order a mysore masala dosa" }, {}],
    });
    expect(JSON.stringify(chat)).not.toContain("confirmation_id");

    expect((await say(reloaded, id, "yes")).last).toMatchObject({ outcome: "order_placed" });
    const [order] = await reloaded.orders();
    expect(order).toMatchObject({ status: "PLACED", total: 686, can_cancel: true });
    expect((await reloaded.cart()).items).toEqual([]);

    // The allergy still holds.
    expect((await say(reloaded, id, "add lemon rice")).last.reply).toMatch(/peanut/);
    expect((await reloaded.cart()).items).toEqual([]);

    await reloaded.logOut();
    expect((await refused(visit(token).cart())).status).toBe(401);
    const later = visit();
    await later.logIn(email, password);
    expect(await later.cancelOrder(order!.order_id)).toMatchObject({ status: "CANCELLED" });
    expect((await later.orders())[0]).toMatchObject({ status: "CANCELLED", can_cancel: false });
  });

  it("follows an order until it is delivered", async () => {
    const web = open([{ calls: [add(DOSA), preview] }]).visit();
    await newCustomer(web);
    const id = await web.startChat();
    await say(web, id, "order a mysore masala dosa");
    await say(web, id, "yes");
    const seen = new Set<string>();
    for (let i = 0; i < 160; i++) {
      seen.add((await web.orders())[0]!.status);
      t.advance(0.5);
    }
    expect([...seen]).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("replaces a cart from another restaurant only after a yes", async () => {
    const other = await t.ctx.db.query.dishes.findFirst({
      where: (d, { and, eq, like }) => and(like(d.name, "Peanut Chikki%"), eq(d.restaurantId, "R031")),
    });
    const web = open([
      { calls: [add(DOSA), preview] },
      { calls: [add(other!.id)] },
      { text: "Okay, your cart stays." },
      { calls: [add(other!.id)] },
    ]).visit();
    await newCustomer(web);
    const id = await web.startChat();
    await say(web, id, "order a mysore masala dosa");
    expect((await say(web, id, "add a peanut chikki")).last.outcome).toBe("awaiting_cart_replacement");
    expect((await web.chat(id)).awaiting_cart_replacement).toBe(true);
    await say(web, id, "No, keep my cart as it is.");
    expect((await web.cart()).items).toMatchObject([{ dish_id: DOSA }]);
    await say(web, id, "add a peanut chikki");
    expect((await say(web, id, "yes")).last.outcome).toBe("awaiting_confirmation");
    expect((await web.cart()).items).toMatchObject([{ dish_id: other!.id }]);
    expect(await web.orders()).toEqual([]);
  });
});

describe("the cart panel", () => {
  const withDosa = async (profile: Partial<ProfileInput> = {}) => {
    const web = open([{ calls: [add(DOSA), preview] }]).visit();
    await newCustomer(web, profile);
    const id = await web.startChat();
    await say(web, id, "order a mysore masala dosa");
    return { web, id };
  };
  it("changes quantities and orders with an explicit confirmation", async () => {
    const { web } = await withDosa();
    expect(await web.setQuantity(await web.cart(), DOSA, 3)).toMatchObject({ total: 1029 });
    const shown = await web.preview();
    expect(await web.orders()).toEqual([]);
    expect(await web.placeOrder(shown.confirmation_id)).toMatchObject({ result: "ORDER_PLACED" });
    // Used once.
    expect((await refused(web.placeOrder(shown.confirmation_id))).code).toBe("CONFIRMATION_USED");
    expect(await web.orders()).toHaveLength(1);
  });
  it("asks twice above ₹2,000", async () => {
    const { web } = await withDosa();
    await web.setQuantity(await web.cart(), DOSA, 6);
    const again = await web.placeOrder((await web.preview()).confirmation_id);
    if (again.result !== "ADDITIONAL_CONFIRMATION_REQUIRED") throw new Error(again.result);
    expect(await web.orders()).toEqual([]);
    expect((await web.placeOrder(again.preview.confirmation_id)).result).toBe("ORDER_PLACED");
  });
  it("refuses a change to a cart that has changed since, and an old preview", async () => {
    const { web, id } = await withDosa();
    const old = await web.cart();
    await web.setQuantity(old, DOSA, 2);
    expect((await refused(web.setQuantity(old, DOSA, 5))).code).toBe("CART_CHANGED");
    expect((await web.cart()).items).toMatchObject([{ quantity: 2 }]);
    // Genie's preview was for one dosa, so a yes to it places nothing.
    expect((await say(web, id, "yes")).last.outcome).toBe("order_not_confirmed");
    expect(await web.orders()).toEqual([]);
  });
  it("shows a new allergy or budget as a problem and cannot be ordered", async () => {
    const { web } = await withDosa();
    await web.updateProfile({ budget: 100 });
    expect((await web.cart()).problems).toMatchObject([{ code: "OVER_BUDGET" }]);
    expect((await refused(web.preview())).code).toBe("OVER_BUDGET");
    await web.updateProfile({ budget: null, allergens: ["sesame"] });
    expect((await web.profile()).unverifiable_allergens).toEqual(["sesame"]);
    expect((await refused(web.preview())).code).toBe("ALLERGEN_UNVERIFIABLE");
    expect(await web.clearCart()).toMatchObject({ items: [], total: 0 });
  });
});

describe("the restaurant pages", () => {
  it("list only dishes that fit, and say on the menu why others are left out", async () => {
    const web = open().visit();
    await newCustomer(web, { diet: "veg", allergens: ["gluten"] });
    const { restaurants } = await web.restaurants({ query: "dosa", max_price: undefined, limit: 20 });
    expect(restaurants.length).toBeGreaterThan(0);
    for (const { dishes } of restaurants)
      for (const d of dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("gluten");
      }
    const menu = await web.menu("R001");
    expect(menu.restaurant.id).toBe("R001");
    const blocked = menu.dishes.filter((d) => !d.can_order);
    expect(blocked.length).toBeGreaterThan(0);
    for (const d of blocked) expect(d.problems[0]!.message, d.name).toBeTruthy();
    // The page offers no button for these. The server refuses them as well.
    expect((await refused(web.addDish(blocked[0]!.id))).status).toBe(422);
    expect((await web.cart()).items).toEqual([]);
  });
  it("replace a cart only when the user agreed to give up exactly that cart", async () => {
    const web = open().visit();
    await newCustomer(web);
    const cart = await web.addDish(DOSA);
    expect(cart).toMatchObject({ total: 343, items: [{ dish_id: DOSA, quantity: 1 }] });
    const seen = { cart_id: cart.cart_id!, version: cart.version };
    const dish = (await web.menu("R031")).dishes.find((d) => d.can_order)!;

    const no = await refused(web.addDish(dish.id, { expected: seen }));
    expect(no).toMatchObject({
      code: "CART_HAS_OTHER_RESTAURANT",
      details: { items: [{ quantity: 1 }], new_restaurant: { id: "R031" } },
    });
    expect((await web.cart()).items).toMatchObject([{ dish_id: DOSA }]);

    // The cart changed while the question was open.
    await web.addDish(DOSA, { expected: seen });
    const yes = { replace: true, expected: { ...seen, restaurant_id: "R031" } };
    expect((await refused(web.addDish(dish.id, yes))).code).toBe("CART_CHANGED");
    expect((await web.cart()).items).toMatchObject([{ dish_id: DOSA, quantity: 2 }]);

    yes.expected.version = (await web.cart()).version;
    expect((await web.addDish(dish.id, yes)).items).toMatchObject([{ dish_id: dish.id, quantity: 1 }]);
    expect(await web.orders()).toEqual([]);
  });
  it("have a picture for every dish and a storefront for every cuisine", async () => {
    const plain = food("something unknown").px.join();
    const names = new Set((await t.ctx.db.query.dishes.findMany()).map((d) => d.name));
    const missing = [...names].filter((n) => !/thali/i.test(n) && food(n).px.join() === plain);
    expect(missing).toEqual([]);
    const cuisines = new Set((await t.ctx.db.query.restaurants.findMany()).map((r) => r.cuisine));
    expect([...cuisines].filter((c) => !CUISINES.includes(c))).toEqual([]);
  });
});

describe("customers are kept apart", () => {
  it("in carts, chats, orders and cancellations", async () => {
    const { visit } = open([{ calls: [add(DOSA), preview] }]);
    const asha = visit();
    const ravi = visit();
    await newCustomer(asha);
    await newCustomer(ravi);
    const id = await asha.startChat();
    await say(asha, id, "order a mysore masala dosa");
    expect((await ravi.cart()).items).toEqual([]);
    expect((await refused(ravi.chat(id))).status).toBe(404);
    expect((await refused(say(ravi, id, "yes"))).status).toBe(404);
    const { confirmation_id } = await asha.preview();
    expect((await refused(ravi.placeOrder(confirmation_id))).code).toBe("CONFIRMATION_INVALID");
    await asha.placeOrder(confirmation_id);
    const [order] = await asha.orders();
    expect(await ravi.orders()).toEqual([]);
    expect((await refused(ravi.cancelOrder(order!.order_id))).status).toBe(404);
    expect((await asha.orders())[0]!.status).toBe("PLACED");
  });
});

describe("the client", () => {
  it("ends the session when the server refuses the token, but not after a wrong password", async () => {
    let ended = 0;
    const { visit } = open();
    const { email } = await newCustomer(visit());
    expect((await refused(visit(null, () => ended++).logIn(email, "wrong password"))).status).toBe(401);
    expect(ended).toBe(0);
    expect((await refused(visit("twg_wrong", () => ended++).cart())).status).toBe(401);
    expect(ended).toBe(1);
  });
  it("says that chat is off without a language model", async () => {
    const web = open([], false).visit();
    expect(await web.options()).toMatchObject({ genie: false, cities: { length: 6 } });
    await newCustomer(web);
    expect((await refused(web.startChat())).code).toBe("GENIE_UNAVAILABLE");
  });
  it("sends a message once, also when the connection is lost", async () => {
    let sent = 0;
    const web = createClient({
      token: "x",
      fetch: () => {
        sent++;
        return new Response('data: {"type":"tool_call","tool":"place_order"}\n\n');
      },
    });
    const events: unknown[] = [];
    const work = async () => {
      for await (const event of web.say("id", "yes")) events.push(event);
    };
    expect(await refused(work())).toMatchObject({ status: 0, code: "NETWORK" });
    expect([events.length, sent]).toEqual([1, 1]);
  });
  it("reads events that arrive in pieces", async () => {
    const bytes = new TextEncoder().encode('data: {"a":"₹1"}\n\ndata: {"a":2}\r\n\r\ndata: {"a":3}');
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const b of bytes) c.enqueue(Uint8Array.of(b));
        c.close();
      },
    });
    const seen: unknown[] = [];
    for await (const event of readEvents(body)) seen.push(event);
    expect(seen).toEqual([{ a: "₹1" }, { a: 2 }, { a: 3 }]);
  });
});

const PUBLIC = new URL("../../apps/web/public/", import.meta.url);
const publicFiles = (kind: RegExp) =>
  readdirSync(PUBLIC)
    .filter((name) => kind.test(name))
    .map((name) => [name, readFileSync(new URL(name, PUBLIC), "utf8")] as const);

describe("the page", () => {
  it("is served with a policy that allows only its own scripts", async () => {
    const { app } = open();
    const page = await app.request("/");
    expect(page.headers.get("content-type")).toContain("text/html");
    const policy = page.headers.get("content-security-policy")!;
    expect(policy).toMatch(/default-src 'none'.*script-src 'self'/);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("unsafe");
    const html = await page.text();
    for (const [, path] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      expect((await app.request(path!)).status, path).toBe(200);
    }
    // Also every module that the scripts import, and every font.
    for (const [file, code] of publicFiles(/\.(js|css)$/)) {
      for (const [, name] of code.matchAll(/(?:from "\.|url\(")(\/[^"]+)"/g)) {
        expect((await app.request(name!)).status, `${name} in ${file}`).toBe(200);
      }
    }
    const motion = await app.request("/motion.js");
    expect(motion.headers.get("content-type")).toContain("text/javascript");
    const font = await app.request("/fonts/onest-latin-wght-normal.woff2");
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(
      Buffer.from(await font.arrayBuffer())
        .subarray(0, 4)
        .toString(),
    ).toBe("wOF2");
    const etag = page.headers.get("etag")!;
    expect((await app.request("/", { headers: { "If-None-Match": etag } })).status).toBe(304);
  });
  it("sends text compressed to browsers that can read it", async () => {
    const { app } = open();
    const get = (path: string, accept?: string) =>
      app.request(path, accept === undefined ? {} : { headers: { "Accept-Encoding": accept } });
    const plain = Buffer.from(await (await get("/app.js")).arrayBuffer());
    for (const [accept, encoding, read] of [
      ["gzip, deflate, br, zstd", "br", brotliDecompressSync],
      ["gzip", "gzip", gunzipSync],
      ["br;q=0, gzip;q=0.5", "gzip", gunzipSync],
    ] as const) {
      const r = await get("/app.js", accept);
      expect(r.headers.get("content-encoding"), accept).toBe(encoding);
      expect(r.headers.get("vary")).toBe("Accept-Encoding");
      expect(r.headers.get("content-type")).toContain("text/javascript");
      const body = Buffer.from(await r.arrayBuffer());
      expect(body.length).toBeLessThan(plain.length / 2);
      expect(read(body).equals(plain)).toBe(true);
    }
    for (const accept of [undefined, "", "identity", "br;q=0", "zstd"]) {
      const r = await get("/style.css", accept);
      expect(r.headers.get("content-encoding"), accept).toBeNull();
      expect(r.headers.get("vary")).toBe("Accept-Encoding");
    }
    // Fonts are compressed already.
    const font = await get("/fonts/onest-latin-wght-normal.woff2", "br");
    expect(font.headers.get("content-encoding")).toBeNull();
    // The page asks again with what it has, in either form.
    const etag = (await get("/app.js", "br")).headers.get("etag")!;
    const again = await app.request("/app.js", {
      headers: { "Accept-Encoding": "br", "If-None-Match": etag },
    });
    expect([again.status, again.headers.get("vary")]).toEqual([304, "Accept-Encoding"]);
  });
  it.each(["/index.html", "/../../package.json", "/%2e%2e/.env", "/tsconfig.json", "/.env"])(
    "does not serve %s",
    async (path) => expect((await open().app.request(path)).status).toBe(404),
  );
  it("never turns text into HTML", () => {
    const code = publicFiles(/\.js$/)
      .map(([, text]) => text)
      .join("\n");
    expect(code).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    // Given a list or false, the browser's own function would show "[object HTMLElement]" or "false".
    expect(code.match(/\.replaceChildren\(/g)).toHaveLength(1);
  });
});
