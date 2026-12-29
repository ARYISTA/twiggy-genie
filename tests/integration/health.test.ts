import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../apps/server/src/app.ts";
import { healthRoutes } from "../../apps/server/src/health.ts";
import { waitUntilReady } from "../../apps/web/public/connect.js";
import type { Commerce } from "../../packages/commerce/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { createTestDatabase } from "../support/database.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const appWith = (db: Commerce["db"]) =>
  createApp({ ...t.ctx, db }, { clientKey: () => "test", allowedHosts: [] });
/** The real database behind a switch. */
function database(before: () => Promise<unknown>) {
  let queries = 0;
  const db = {
    execute: async (query: string) => {
      queries++;
      await before();
      return t.ctx.db.execute(query);
    },
  } as unknown as Commerce["db"];
  return { db, queries: () => queries };
}
const refused = () =>
  Promise.reject(Object.assign(new Error("secret-host refused"), { code: "ECONNREFUSED" }));

it("is ready with a database and a catalogue", async () => {
  const response = await appWith(t.ctx.db).request("/health/ready");
  expect([response.status, await response.json()]).toEqual([200, { status: "ready" }]);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("says ok on the bare path only when it is ready", async () => {
  const ok = await appWith(t.ctx.db).request("/health");
  expect([ok.status, await ok.json()]).toEqual([200, { status: "ok" }]);
  const down = await appWith(database(refused).db).request("/health");
  expect([down.status, await down.json()]).toEqual([503, { status: "starting", waiting_for: "database" }]);
});

it("is live but not ready without a database, and gives no details away", async () => {
  const { db, queries } = database(refused);
  const app = appWith(db);
  const live = await app.request("/health/live");
  expect([live.status, await live.json(), queries()]).toEqual([200, { status: "live" }, 0]);
  const ready = await app.request("/health/ready");
  expect([ready.status, await ready.json()]).toEqual([503, { status: "starting", waiting_for: "database" }]);
});

it("answers in time while the database is silent, with one query for everyone", async () => {
  let wake = () => {};
  const asleep = new Promise<void>((resolve) => (wake = resolve));
  const { db, queries } = database(() => asleep);
  const app = healthRoutes({ db }, 50);
  const answers = await Promise.all(Array.from({ length: 20 }, async () => app.request("/ready")));
  expect(answers.every((a) => a.status === 503)).toBe(true);
  expect(queries()).toBe(1);
  wake();
  await expect.poll(async () => (await app.request("/ready")).status).toBe(200);
});

it("is not ready before the migrations and the catalogue", async () => {
  const empty = await createTestDatabase();
  try {
    const body = async () => (await appWith(empty.db).request("/health/ready")).json();
    expect(await body()).toEqual({ status: "starting", waiting_for: "catalogue" });
    await empty.db.execute(sql`drop table restaurants cascade`);
    expect(await body()).toEqual({ status: "starting", waiting_for: "catalogue" });
    expect((await appWith(empty.db).request("/health")).status).toBe(503);
  } finally {
    await empty.drop();
  }
});

it("lets the web app through as soon as the database recovers", async () => {
  let down = true;
  const app = appWith(database(() => (down ? refused() : Promise.resolve())).db);
  const states: string[] = [];
  const ready = await waitUntilReady({
    fetch: (path, init) => app.request(path, init),
    onState: (state) => {
      states.push(state);
      if (state === "database") down = false;
    },
  });
  expect(ready).toBe(true);
  expect(states).toEqual(["connecting", "database", "ready"]);
});
