// "Speed up delivery" on the tracking page: one order's simulator runs at 1x, 2x or 5x.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DemoSpeed, orderSchema, type TrackedOrder, trackedOrderSchema } from "@twiggy/contracts";
import { createApp } from "../../apps/server/src/app.ts";
import {
  addToCart,
  cancelOrder,
  type Commerce,
  connect,
  createEvalUser,
  listTrackedOrders,
  placeOrder,
  previewOrder,
  schema,
  setOrderSpeed,
  skipOrderStep,
  trackOrder,
} from "../../packages/commerce/src/index.ts";
import { createTestCommerce, expectError, type TestCommerce } from "../support/commerce.ts";
import { violatedConstraint } from "../support/database.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const ALL = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const PREP = 10; // D0001

async function order(userId?: string, ctx = t.ctx) {
  const owner = userId ?? (await t.newUser());
  await addToCart(ctx, owner, { dish_id: "D0001" });
  const placed = await placeOrder(ctx, owner, (await previewOrder(ctx, owner, {})).confirmation_id);
  if (placed.result !== "ORDER_PLACED") throw new Error("not placed");
  const { order } = placed;
  const minutes = (Date.parse(order.estimated_delivery_at) - Date.parse(order.placed_at)) / 60_000;
  return { userId: owner, id: order.order_id, order, minutes };
}
const tracked = async (userId: string, id: string, ctx = t.ctx): Promise<TrackedOrder> =>
  trackedOrderSchema.parse((await listTrackedOrders(ctx, userId)).find((o) => o.order_id === id));
const minutesAfter = (o: TrackedOrder) =>
  o.history.map((h) => (Date.parse(h.at) - Date.parse(o.placed_at)) / 60_000);

describe("progress", () => {
  it("is normal until the user asks for more", async () => {
    const { userId, id, minutes } = await order();
    expect((await tracked(userId, id)).demo).toMatchObject({
      speed: 1,
      server_speed: 1,
      accelerated: false,
      stage: { to: new Date(t.ctx.now().getTime() + 60_000).toISOString() },
    });
    t.advance(minutes - 0.1);
    expect((await tracked(userId, id)).status).toBe("OUT_FOR_DELIVERY");
    t.advance(0.1);
    const done = await tracked(userId, id);
    expect(minutesAfter(done)).toEqual([0, 1, 2, PREP, minutes]);
    expect(done.demo).toMatchObject({ accelerated: false, stage: null });
  });

  it.each<DemoSpeed>([2, 5])(
    "reaches every status in order at %dx, and keeps the estimate",
    async (speed) => {
      const { userId, id, minutes, order: placed } = await order();
      const changed = await setOrderSpeed(t.ctx, userId, id, speed);
      expect(changed).toMatchObject({ status: "PLACED", demo: { speed, accelerated: true } });
      const seen = new Set<string>();
      for (let i = 0; i < 400; i++) {
        seen.add((await tracked(userId, id)).status);
        if (seen.has("DELIVERED")) break;
        t.advance(0.1);
      }
      expect([...seen]).toEqual(ALL);
      const done = await tracked(userId, id);
      expect(done.history.map((h) => h.status)).toEqual(ALL);
      for (const [i, m] of [0, 1, 2, PREP, minutes].entries())
        expect(minutesAfter(done)[i]).toBeCloseTo(m / speed, 3);
      expect(done.estimated_delivery_at).toBe(placed.estimated_delivery_at);
    },
  );

  it("applies from the moment of the change, and never moves the order by itself", async () => {
    const { userId, id, minutes } = await order();
    t.advance(6);
    const before = await tracked(userId, id);
    const fast = await setOrderSpeed(t.ctx, userId, id, 5);
    expect({ ...fast, demo: null }).toEqual({ ...before, demo: null });
    t.advance(0.4); // two simulated minutes: 8 of 10
    const slow = await setOrderSpeed(t.ctx, userId, id, 1);
    expect(slow).toMatchObject({ status: "PREPARING", demo: { speed: 1, accelerated: true } });
    // Straight-line progress: 8 of the 10 minutes, so 6 of the 8 that cooking takes.
    const [from, to] = [Date.parse(slow.demo.stage!.from), Date.parse(slow.demo.stage!.to)];
    expect((t.ctx.now().getTime() - from) / (to - from)).toBeCloseTo(6 / 8, 4);
    t.advance(1.9);
    expect((await tracked(userId, id)).status).toBe("PREPARING");
    t.advance(0.11);
    expect((await tracked(userId, id)).status).toBe("OUT_FOR_DELIVERY");
    t.advance(minutes);
    expect(minutesAfter(await tracked(userId, id)).map((m) => Math.round(m * 100) / 100)).toEqual([
      0,
      1,
      2,
      8.4,
      Math.round((8.4 + minutes - PREP) * 100) / 100,
    ]);
  });

  it("records every status when nobody was watching", async () => {
    const { userId, id, minutes } = await order();
    await setOrderSpeed(t.ctx, userId, id, 5);
    t.advance(minutes);
    expect((await trackOrder(t.ctx, userId, id)).history.map((h) => h.status)).toEqual(ALL);
  });

  it("never goes back, however often the speed changes at the edge of a status", async () => {
    const { userId, id, minutes } = await order();
    let highest = 0;
    for (let i = 0; i < 300; i++) {
      const { status } = await setOrderSpeed(t.ctx, userId, id, ([5, 1, 2] as const)[i % 3]!).catch(() =>
        tracked(userId, id),
      );
      expect(ALL.indexOf(status)).toBeGreaterThanOrEqual(highest);
      expect(ALL.indexOf(status)).toBeLessThanOrEqual(highest + 1);
      highest = ALL.indexOf(status);
      t.advance(minutes / 700 + 0.00001);
    }
    expect((await tracked(userId, id)).history.map((h) => h.status)).toEqual(ALL.slice(0, highest + 1));
    expect(highest).toBeGreaterThan(2);
  });

  it("works on top of SIMULATOR_SPEED", async () => {
    const demo = { ...t.ctx, simulatorSpeed: 10 };
    const { userId, id, minutes } = await order(undefined, demo);
    expect(await setOrderSpeed(demo, userId, id, 5)).toMatchObject({ demo: { speed: 5, server_speed: 10 } });
    t.advance(minutes / 50 + 0.001);
    expect((await tracked(userId, id)).status).toBe("DELIVERED");
  });
});

describe("skipping a step", () => {
  const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"] as const;
  it("moves one step at a time, records each with its real time, and keeps the estimate", async () => {
    const { userId, id, order: placed } = await order();
    for (const [i, from] of STEPS.entries()) {
      t.advance(0.1);
      const next = await skipOrderStep(t.ctx, userId, id, from);
      expect(next.status).toBe(ALL[i + 1]);
      expect(next.history.map((h) => h.status)).toEqual(ALL.slice(0, i + 2));
      expect(next.history.at(-1)!.at).toBe(t.ctx.now().toISOString());
      expect(next).toMatchObject({
        estimated_delivery_at: placed.estimated_delivery_at,
        demo: { speed: 1, accelerated: true },
      });
    }
    await expectError(skipOrderStep(t.ctx, userId, id, "OUT_FOR_DELIVERY"), "ORDER_FINISHED");
    expect((await tracked(userId, id)).history).toHaveLength(5);
  });
  it("goes on normally from the new step, at the chosen speed", async () => {
    const { userId, id, minutes } = await order();
    await setOrderSpeed(t.ctx, userId, id, 5);
    for (const from of STEPS.slice(0, 3)) await skipOrderStep(t.ctx, userId, id, from);
    t.advance((minutes - PREP) / 5 - 0.01);
    expect(await tracked(userId, id)).toMatchObject({ status: "OUT_FOR_DELIVERY", demo: { speed: 5 } });
    t.advance(0.02);
    expect((await tracked(userId, id)).status).toBe("DELIVERED");
  });
  it("skips once for ten clicks at the same time", async () => {
    await t.warmUp();
    const { userId, id } = await order();
    t.advance(2);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => skipOrderStep(t.ctx, userId, id, "PREPARING")),
    );
    for (const r of results) expect(r).toEqual(results[0]);
    expect(results[0]!.status).toBe("OUT_FOR_DELIVERY");
  });
  it("ends cancelling when it reaches cooking, not before", async () => {
    const { userId, id } = await order();
    expect((await skipOrderStep(t.ctx, userId, id, "PLACED")).can_cancel).toBe(true);
    expect((await skipOrderStep(t.ctx, userId, id, "ACCEPTED")).can_cancel).toBe(false);
    await expectError(cancelOrder(t.ctx, userId, id), "ORDER_NOT_CANCELLABLE");
  });
  it("is refused for cancelled orders and for other users", async () => {
    const { userId, id } = await order();
    await expectError(skipOrderStep(t.ctx, await t.newUser(), id, "PLACED"), "NOT_FOUND");
    expect((await tracked(userId, id)).status).toBe("PLACED");
    await cancelOrder(t.ctx, userId, id);
    await expectError(skipOrderStep(t.ctx, userId, id, "PLACED"), "ORDER_FINISHED");
  });
});

it("keeps the speed after a restart of the server", async () => {
  const { userId, id } = await order();
  t.advance(1.5);
  const before = await setOrderSpeed(t.ctx, userId, id, 5);
  // Another process: its own connections to the same database, and nothing in memory.
  const { rows } = await t.ctx.db.execute<{ name: string }>(sql`select current_database() as name`);
  const url = new URL(
    process.env.TEST_DATABASE_URL ?? "postgres://twiggy:twiggy_local@127.0.0.1:54329/twiggy",
  );
  url.pathname = `/${rows[0]!.name}`;
  const { db, pool } = connect(url.href);
  try {
    const restarted: Commerce = { ...t.ctx, db };
    expect(await tracked(userId, id, restarted)).toEqual(before);
    t.advance(0.11);
    expect((await tracked(userId, id, restarted)).status).toBe("PREPARING");
    t.advance(1.6);
    expect((await tracked(userId, id, restarted)).status).toBe("OUT_FOR_DELIVERY");
  } finally {
    await pool.end();
  }
});

describe("requests at the same time", () => {
  it("count once when they ask for the same speed", async () => {
    await t.warmUp();
    const { userId, id } = await order();
    t.advance(1);
    const results = await Promise.all(Array.from({ length: 10 }, () => setOrderSpeed(t.ctx, userId, id, 5)));
    for (const r of results) expect(r).toEqual(results[0]);
    t.advance(0.19);
    // Asking again later does not start anything over.
    expect((await setOrderSpeed(t.ctx, userId, id, 5)).demo).toEqual(results[0]!.demo);
    expect((await tracked(userId, id)).history).toHaveLength(2);
    t.advance(0.02);
    expect((await tracked(userId, id)).history).toHaveLength(3);
  });
  it("write each status once, together with readers", async () => {
    await t.warmUp();
    const { userId, id, minutes } = await order();
    for (let i = 0; i < 8; i++) {
      await Promise.allSettled([
        ...([1, 2, 5] as const).map((speed) => setOrderSpeed(t.ctx, userId, id, speed)),
        ...Array.from({ length: 5 }, () => trackOrder(t.ctx, userId, id)),
      ]);
      t.advance(minutes / 8);
    }
    t.advance(minutes);
    const { history } = await trackOrder(t.ctx, userId, id);
    expect(history.map((h) => h.status)).toEqual(ALL);
    const times = history.map((h) => Date.parse(h.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
  it("either cancel the order or find it finished", async () => {
    await t.warmUp();
    for (let i = 0; i < 5; i++) {
      const { userId, id } = await order();
      const [cancelled, sped] = await Promise.allSettled([
        cancelOrder(t.ctx, userId, id),
        setOrderSpeed(t.ctx, userId, id, 5),
      ]);
      expect(cancelled.status).toBe("fulfilled");
      if (sped.status === "rejected") expect(sped.reason).toMatchObject({ code: "ORDER_FINISHED" });
      t.advance(100);
      expect((await trackOrder(t.ctx, userId, id)).history.map((h) => h.status)).toEqual([
        "PLACED",
        "CANCELLED",
      ]);
    }
  });
});

describe("limits", () => {
  it("refuses finished orders and leaves them as they were", async () => {
    const cancelled = await order();
    await cancelOrder(t.ctx, cancelled.userId, cancelled.id);
    const delivered = await order();
    t.advance(delivered.minutes);
    for (const { userId, id } of [cancelled, delivered]) {
      const before = await tracked(userId, id);
      const error = await expectError(setOrderSpeed(t.ctx, userId, id, 5), "ORDER_FINISHED");
      expect(error.details).toEqual({ status: before.status });
      t.advance(100);
      expect(await tracked(userId, id)).toEqual(before);
    }
  });
  it("keeps the cancellation rule: until cooking starts, at any speed", async () => {
    const early = await order();
    await setOrderSpeed(t.ctx, early.userId, early.id, 5);
    t.advance(0.3);
    expect((await cancelOrder(t.ctx, early.userId, early.id)).status).toBe("CANCELLED");
    const late = await order();
    await setOrderSpeed(t.ctx, late.userId, late.id, 5);
    t.advance(0.41);
    await expectError(cancelOrder(t.ctx, late.userId, late.id), "ORDER_NOT_CANCELLABLE");
  });
  it("changes only the chosen order, not another one of the same user or of someone else", async () => {
    const first = await order();
    const second = await order(first.userId);
    const other = await order();
    await setOrderSpeed(t.ctx, first.userId, first.id, 5);
    t.advance(2.1);
    expect((await tracked(first.userId, first.id)).status).toBe("OUT_FOR_DELIVERY");
    expect(await tracked(first.userId, second.id)).toMatchObject({ status: "PREPARING", demo: { speed: 1 } });
    expect(await tracked(other.userId, other.id)).toMatchObject({
      status: "PREPARING",
      demo: { speed: 1, accelerated: false },
    });
  });
  it("is enforced by the database too", async () => {
    const change = t.ctx.db.update(schema.orders).set({ demoSpeed: 100 });
    expect(await violatedConstraint(change)).toBe("orders_demo_valid");
  });
});

describe("over HTTP", () => {
  const open = () => createApp(t.ctx, { clientKey: () => Math.random().toString(), allowedHosts: [] });
  const post = (id: string, body: unknown, token?: string, action = "speed") =>
    open().request(`/api/orders/${id}/${action}`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: JSON.stringify(body),
    });
  const visitor = async () => {
    const { token } = await createEvalUser(t.ctx, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    return token;
  };
  async function placed() {
    const token = await visitor();
    const call = async (path: string, body: unknown) =>
      (
        await open().request(path, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        })
      ).json();
    await call("/api/cart/items", { dish_id: "D0001" });
    const { confirmation_id } = (await call("/api/orders/preview", {})) as { confirmation_id: string };
    const { order } = (await call("/api/orders", { confirmation_id })) as { order: { order_id: string } };
    return { token, id: order.order_id };
  }

  it("changes the speed for the owner, and the list shows it", async () => {
    const { token, id } = await placed();
    const response = await post(id, { speed: 5 }, token);
    expect(response.status).toBe(200);
    const changed = trackedOrderSchema.parse(await response.json());
    expect(changed.demo.speed).toBe(5);
    const list = await open().request("/api/orders", { headers: { Authorization: `Bearer ${token}` } });
    expect(await list.json()).toEqual({ orders: [changed] });
  });
  it("refuses people without a token and other users, and tells neither whether the order exists", async () => {
    const { token, id } = await placed();
    expect((await post(id, { speed: 5 })).status).toBe(401);
    expect((await post(id, { speed: 5 }, "twg_wrong")).status).toBe(401);
    const stranger = await visitor();
    const real = await post(id, { speed: 5 }, stranger);
    const fake = await post("00000000-0000-4000-8000-000000000000", { speed: 5 }, stranger);
    expect([real.status, await real.text()]).toEqual([404, await fake.text()]);
    const list = await open().request("/api/orders", { headers: { Authorization: `Bearer ${token}` } });
    expect(await list.json()).toMatchObject({ orders: [{ demo: { speed: 1, accelerated: false } }] });
  });
  it("skips a step for the owner only, and only from a step that has a next one", async () => {
    const { token, id } = await placed();
    const from = { from: "PLACED" };
    expect((await post(id, from, undefined, "skip")).status).toBe(401);
    expect((await post(id, from, await visitor(), "skip")).status).toBe(404);
    for (const body of [{}, { from: "DELIVERED" }, { from: "PLACED", to: "DELIVERED" }])
      expect((await post(id, body, token, "skip")).status).toBe(400);
    const response = await post(id, from, token, "skip");
    expect(trackedOrderSchema.parse(await response.json()).status).toBe("ACCEPTED");
  });
  it.each([{ speed: 3 }, { speed: 0 }, { speed: -5 }, { speed: "5" }, {}, { speed: 5, status: "DELIVERED" }])(
    "refuses %j",
    async (body) => {
      const { token, id } = await placed();
      expect((await post(id, body, token)).status).toBe(400);
    },
  );
});

it("gives MCP and the agent the same order as before, without the demo fields", async () => {
  const { userId, id } = await order();
  await setOrderSpeed(t.ctx, userId, id, 5);
  for (const seen of [await trackOrder(t.ctx, userId, id), await cancelOrder(t.ctx, userId, id)])
    expect(Object.keys(seen).sort()).toEqual(Object.keys(orderSchema.shape).sort());
});
