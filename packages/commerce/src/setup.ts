// Mistakes in the setup, explained in one line instead of a stack trace.
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { type Database, isTransient } from "./db/client.ts";
import { SetupError } from "./errors.ts";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));
const NO_TABLES = 'The database has no tables yet. Run "npm run db:migrate".';

/** What to do about this error, or null when it is not a mistake in the setup. It never repeats the address or password. */
export function setupHint(error: unknown): string | null {
  if (error instanceof SetupError) return error.message;
  // Drizzle wraps the database's error, together with the whole statement.
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  switch ((cause as { code?: string } | null)?.code) {
    case "42P01": // a table is missing
    case "3F000": // a schema is missing
      return NO_TABLES;
    case "42703": // a column is missing
      return 'The tables are older than this version. Run "npm run db:migrate".';
    case "28P01":
    case "28000":
      return "The database refused the user or password in DATABASE_URL. Check it in .env.";
    case "3D000":
      return "The database named in DATABASE_URL does not exist. Check the name in .env.";
  }
  return cause instanceof Error && isTransient(cause)
    ? 'The database does not answer. Start it with "npm run db:up", and check DATABASE_URL in .env.'
    : null;
}

/** Prints the hint and ends the process. Any other error is thrown again, with its details. */
export function stopWithHint(error: unknown): never {
  const hint = setupHint(error);
  if (hint === null) throw error;
  console.error(hint);
  process.exit(1);
}

/** Throws unless the database answers, every migration has run, and the catalogue is loaded. */
export async function assertDatabaseReady(db: Database) {
  const { rows: done } = await db.execute<{ last: string | null }>(
    "select max(created_at) as last from drizzle.__drizzle_migrations",
  );
  const last = done[0]?.last ?? null;
  if (last === null) throw new SetupError(NO_TABLES);
  const newest = Math.max(
    ...readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR }).map((m) => m.folderMillis),
  );
  if (Number(last) < newest) {
    throw new SetupError('The tables are older than this version. Run "npm run db:migrate".');
  }
  const { rows } = await db.execute<{ loaded: boolean }>(
    "select exists(select 1 from restaurants) and exists(select 1 from dishes) as loaded",
  );
  if (!rows[0]?.loaded) throw new SetupError('The catalogue is empty. Run "npm run db:seed".');
}
