// A proxy in front of the real database, so that connections can be refused and cut.
import { connect as dial, createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connect } from "../../packages/commerce/src/index.ts";

const DATABASE = new URL(
  process.env.TEST_DATABASE_URL ?? "postgres://twiggy:twiggy_local@127.0.0.1:54329/twiggy",
);
let proxy: Server;
let open: Set<Socket>;
let refuse = 0;
let tries = 0;
let pools: { end: () => Promise<void> }[] = [];

beforeEach(async () => {
  open = new Set();
  refuse = tries = 0;
  pools = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  proxy = createServer((socket) => {
    tries++;
    socket.on("error", () => {});
    if (tries <= refuse) return void socket.destroy();
    const upstream = dial(Number(DATABASE.port), DATABASE.hostname);
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    socket.pipe(upstream).pipe(socket);
    open.add(socket);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await Promise.all(pools.map((p) => p.end()));
  open.forEach((s) => s.destroy());
  await new Promise((resolve) => proxy.close(resolve));
  vi.restoreAllMocks();
});
function database() {
  const url = new URL(DATABASE);
  url.host = `127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const { db, pool } = connect(url.href);
  pools.push(pool);
  return db;
}
const cut = async () => {
  open.forEach((s) => s.destroy());
  await new Promise((resolve) => setTimeout(resolve, 50));
};

it("tries again while the database does not accept connections yet", async () => {
  refuse = 2;
  expect((await database().execute(sql`select 1 as one`)).rows).toEqual([{ one: 1 }]);
  expect(tries).toBe(3);
});
it("gives up after a few tries", async () => {
  refuse = Infinity;
  await expect(database().execute(sql`select 1`)).rejects.toThrow();
  expect(tries).toBe(4);
});
it("does not try again with a wrong password", async () => {
  const url = new URL(DATABASE);
  url.host = `127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  url.password = "wrong";
  const { db, pool } = connect(url.href);
  pools.push(pool);
  await expect(db.execute(sql`select 1`)).rejects.toThrow();
  expect(tries).toBe(1);
});
it("survives a connection that is cut while idle, and opens a new one", async () => {
  const db = database();
  await db.execute(sql`select 1`);
  await cut();
  expect((await db.execute(sql`select 2 as two`)).rows).toEqual([{ two: 2 }]);
});
it("never repeats a statement or transaction that was cut off", async () => {
  const db = database();
  let runs = 0;
  await expect(
    db.transaction(async (tx) => {
      runs++;
      await tx.execute(sql`select 1`);
      await cut();
      await tx.execute(sql`select 2`);
    }),
  ).rejects.toThrow();
  const slow = db.execute(sql`select pg_sleep(5)`);
  const failed = expect(slow).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 300));
  await cut();
  await failed;
  expect(runs).toBe(1);
  expect((await db.execute(sql`select 3 as three`)).rows).toEqual([{ three: 3 }]);
});
