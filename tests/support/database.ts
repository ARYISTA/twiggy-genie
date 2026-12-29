import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { connect, type Database } from "../../packages/commerce/src/db/client.ts";
import { runMigrations } from "../../packages/commerce/src/db/migrate.ts";

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? "postgres://twiggy:twiggy_local@127.0.0.1:54329/twiggy";

async function admin(statement: string) {
  const client = new Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** A new, migrated database for one test file. The development database is never touched. */
export async function createTestDatabase(): Promise<{ db: Database; drop: () => Promise<void> }> {
  const name = `twiggy_test_${randomBytes(6).toString("hex")}`;
  await admin(`create database ${name}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const { db, pool } = connect(url.href);
  const drop = async () => {
    await pool.end();
    await admin(`drop database ${name}`);
  };
  try {
    await runMigrations(db);
  } catch (error) {
    await drop();
    throw error;
  }
  return { db, drop };
}

/** Runs a query that must fail and returns the violated constraint's name. */
export async function violatedConstraint(query: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await query;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    if (cause?.constraint) return cause.constraint;
    throw error;
  }
  return undefined;
}
