// Mistakes in the setup, made with the real commands. Each must end with one line that says what to do.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../apps/server/src/app.ts";
import type { RequestRecord } from "../../apps/server/src/api/middleware/request-log.ts";
import { readConfig } from "../../apps/server/src/config.ts";
import { assertDatabaseReady } from "../../packages/commerce/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { createTestDatabase } from "../support/database.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SERVER = "apps/server/src/index.ts";
const MIGRATE = "packages/commerce/src/db/migrate.ts";
const SEED = "scripts/seed.ts";

let t: TestCommerce;
let loaded: string;
let empty: Awaited<ReturnType<typeof createTestDatabase>>;
let migrated: string;
const urlOf = async (db: TestCommerce["ctx"]["db"]) => {
  const { rows } = await db.execute<{ name: string }>(sql`select current_database() as name`);
  const url = new URL(
    process.env.TEST_DATABASE_URL ?? "postgres://twiggy:twiggy_local@127.0.0.1:54329/twiggy",
  );
  url.pathname = `/${rows[0]!.name}`;
  return url.href;
};
beforeAll(async () => {
  t = await createTestCommerce();
  empty = await createTestDatabase();
  [loaded, migrated] = await Promise.all([urlOf(t.ctx.db), urlOf(empty.db)]);
});
afterAll(async () => {
  await t?.drop();
  await empty?.drop();
});

/** Runs a command until it ends, or until it says `until`. */
function run(file: string, env: Record<string, string>, until?: string) {
  const { DATABASE_URL: _, LLM_PROVIDER: __, ...rest } = process.env;
  const child = spawn(process.execPath, [file], { cwd: ROOT, env: { ...rest, PORT: "0", ...env } });
  let out = "";
  let err = "";
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    child.stdout.on("data", (d) => {
      out += String(d);
      if (until && out.includes(until)) child.kill();
    });
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}
async function hint(file: string, env: Record<string, string>) {
  const { code, out, err } = await run(file, env);
  expect(code).toBe(1);
  expect(out).not.toContain("Twiggy is running");
  expect(err.trim().split("\n"), err).toHaveLength(1);
  return err;
}
const changed = (url: string, change: (u: URL) => void) => {
  const u = new URL(url);
  change(u);
  return u.href;
};

describe("a wrong setup", () => {
  it("names a database that does not answer, in every command", async () => {
    // Nothing listens on port 1.
    const DATABASE_URL = "postgres://someone:secret-word@127.0.0.1:1/twiggy";
    // Together, because every command tries several times, and Windows takes seconds to refuse each one.
    for (const text of await Promise.all(
      [SERVER, MIGRATE, SEED].map((file) => hint(file, { DATABASE_URL })),
    )) {
      expect(text).toContain("npm run db:up");
      expect(text).not.toContain("secret-word");
    }
  });
  it("names a wrong password and a wrong database", async () => {
    const wrongPassword = changed(loaded, (u) => (u.password = "secret-word"));
    const text = await hint(SERVER, { DATABASE_URL: wrongPassword });
    expect(text).toContain("refused the user or password");
    expect(text).not.toContain("secret-word");
    const wrongName = changed(loaded, (u) => (u.pathname = "/not_there"));
    expect(await hint(SERVER, { DATABASE_URL: wrongName })).toContain("does not exist");
  });
  it("names a missing setting", async () => {
    expect(await hint(SEED, {})).toContain("Copy .env.example to .env");
  });
  it("names the missing catalogue and the missing dataset", async () => {
    expect(await hint(SERVER, { DATABASE_URL: migrated })).toContain("npm run db:seed");
    const DATASET_DIR = path.join(os.tmpdir(), "twiggy-not-there");
    expect(await hint(SEED, { DATABASE_URL: migrated, DATASET_DIR })).toContain("npm run data:fetch");
  });
  it("names missing and old tables", async () => {
    const other = await createTestDatabase();
    try {
      const DATABASE_URL = await urlOf(other.db);
      await other.db.execute(
        sql`delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)`,
      );
      await expect(assertDatabaseReady(other.db)).rejects.toThrow("older than this version");
      await other.db.execute(sql`drop schema drizzle cascade`);
      await other.db.execute(sql`drop schema public cascade`);
      await other.db.execute(sql`create schema public`);
      for (const file of [SERVER, SEED]) {
        const text = await hint(file, { DATABASE_URL });
        expect(text).toContain("npm run db:migrate");
        expect(text).not.toContain("insert into");
      }
    } finally {
      await other.drop();
    }
  });
  it("names a port that is in use", async () => {
    const other = createServer();
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    const PORT = String((other.address() as AddressInfo).port);
    try {
      expect(await hint(SERVER, { DATABASE_URL: loaded, PORT })).toContain(`Port ${PORT} is already in use`);
    } finally {
      other.close();
    }
  });
});

it("starts with a right setup", async () => {
  const { out, err } = await run(SERVER, { DATABASE_URL: loaded }, "Twiggy is running");
  expect(out).toContain("Twiggy is running");
  expect(err).toBe("");
});

it("records method, path, status and time of a request, and nothing about the user", async () => {
  const records: RequestRecord[] = [];
  const app = createApp(t.ctx, {
    clientKey: () => "192.0.2.7",
    allowedHosts: [],
    log: (r) => records.push(r),
  });
  await app.request("/api/restaurants?query=secret-dish", { headers: { Authorization: "Bearer secret" } });
  await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "secret@example.com" }),
  });
  await app.request("/not-there");
  await app.request("/health/live");
  const ms = expect.any(Number) as number;
  expect(records).toEqual([
    { event: "request", method: "GET", path: "/api/restaurants", status: 401, ms },
    { event: "request", method: "POST", path: "/api/auth/login", status: 400, ms },
    { event: "request", method: "GET", path: "/not-there", status: 404, ms },
  ]);
  expect(JSON.stringify(records)).not.toMatch(/secret|192/);
});

it("lists every setting in .env.example, and its values are accepted", () => {
  const text = readFileSync(path.join(ROOT, ".env.example"), "utf8");
  const env = Object.fromEntries([...text.matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
  expect(Object.keys(env)).toEqual(
    expect.arrayContaining(["NVIDIA_MODEL", "GEMINI_MODEL", "NVIDIA_THINKING"]),
  );
  const config = readConfig(env);
  // The speech recognition models are not meant to be changed, so the example does not mention them.
  const hidden = ["ELEVENLABS_LIVE_MODEL", "ELEVENLABS_STT_MODEL"];
  expect(Object.keys(config).filter((k) => !(k in env) && !hidden.includes(k))).toEqual([]);
  // The example says what holds without it.
  const plain = readConfig({ DATABASE_URL: env.DATABASE_URL });
  expect({ ...config, LLM_FALLBACK_PROVIDER: undefined }).toMatchObject({
    NVIDIA_MODEL: plain.NVIDIA_MODEL,
    GEMINI_MODEL: plain.GEMINI_MODEL,
    LLM_TIMEOUT_SECONDS: plain.LLM_TIMEOUT_SECONDS,
    NVIDIA_THINKING: plain.NVIDIA_THINKING,
  });
});
