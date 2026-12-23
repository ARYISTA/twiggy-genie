import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { connect, type Database, requireDatabaseUrl } from "./client.ts";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));

export const runMigrations = (db: Database) => migrate(db, { migrationsFolder: MIGRATIONS_DIR });

if (import.meta.main) {
  const { db, pool } = connect(requireDatabaseUrl());
  try {
    await runMigrations(db);
    console.log("Migrations are up to date.");
  } finally {
    await pool.end();
  }
}
