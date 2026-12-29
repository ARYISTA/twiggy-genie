import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient, type PoolConfig } from "pg";
import { SetupError } from "../errors.ts";
import * as schema from "./schema.ts";

export type Database = NodePgDatabase<typeof schema>;

export function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new SetupError("DATABASE_URL is not set. Copy .env.example to .env first.");
  return url;
}

/** Network errors, and PostgreSQL's codes for "starting up", "shutting down" and "too many connections". */
const TRANSIENT = new Set([
  ...["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENOTFOUND"],
  ...["57P01", "57P02", "57P03", "53300", "08000", "08001", "08006"],
]);
export const isTransient = (error: unknown): boolean => {
  const { code, message = "", errors } = error as { code?: string; message?: string; errors?: unknown[] };
  // Node reports a host with several addresses as one error that holds the others.
  return (
    (code !== undefined && TRANSIENT.has(code)) ||
    /connection terminated|timeout expired|timeout exceeded when trying to connect/i.test(message) ||
    (errors ?? []).some(isTransient)
  );
};
const RETRY_AFTER_MS = [100, 400, 1500];

type Callback = (error: Error | undefined, client?: PoolClient, done?: (release?: unknown) => void) => void;

/**
 * Tries again to open a connection, for example while a hosted database wakes up. Nothing has been sent at that point,
 * so this can never run a statement twice. A statement that fails is not repeated: it may have placed an order.
 */
class PatientPool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: Callback): void;
  override connect(callback?: Callback): Promise<PoolClient> | void {
    const client = this.#open();
    if (!callback) return client;
    // Outside the promise, so that an error in the callback is not swallowed.
    client.then(
      (c) => setImmediate(callback, undefined, c, (e?: unknown) => c.release(e as Error)),
      (e: unknown) => setImmediate(callback, e as Error),
    );
  }
  async #open(): Promise<PoolClient> {
    for (const wait of RETRY_AFTER_MS) {
      try {
        return await super.connect();
      } catch (error) {
        if (!isTransient(error) || this.ending) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    return super.connect();
  }
}

const report = (error: Error) => console.warn(`A database connection was lost: ${error.message}`);

export function connect(url: string, options: PoolConfig = {}): { db: Database; pool: Pool } {
  const pool = new PatientPool({
    connectionString: url,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    ...options,
  });
  // Without these, Node stops the whole server when the database closes a connection. The pool replaces it.
  pool.on("error", report);
  pool.on("connect", (client) => client.on("error", () => {}));
  return { db: drizzle(pool, { schema }), pool };
}
