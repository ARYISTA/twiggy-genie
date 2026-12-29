import { migrate } from "drizzle-orm/node-postgres/migrator";
import { MIGRATIONS_DIR, stopWithHint } from "../setup.ts";
import { connect, type Database, requireDatabaseUrl } from "./client.ts";

export const runMigrations = (db: Database) => migrate(db, { migrationsFolder: MIGRATIONS_DIR });

if (import.meta.main) {
  try {
    const { db, pool } = connect(requireDatabaseUrl());
    try {
      await runMigrations(db);
      console.log("Migrations are up to date.");
    } finally {
      await pool.end();
    }
  } catch (error) {
    stopWithHint(error);
  }
}
