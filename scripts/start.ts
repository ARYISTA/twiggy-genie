// Starts a deployed server: checks the settings, updates the database, then listens. Every step is safe to repeat.
import { readConfig } from "../apps/server/src/config.ts";
import { connect } from "../packages/commerce/src/db/client.ts";
import { runMigrations } from "../packages/commerce/src/db/migrate.ts";
import { loadDataset } from "../packages/commerce/src/seed/dataset.ts";
import { seedCatalogue } from "../packages/commerce/src/seed/seed.ts";
import { stopWithHint } from "../packages/commerce/src/setup.ts";

try {
  const { DATABASE_URL } = readConfig(process.env);
  const { db, pool } = connect(DATABASE_URL);
  try {
    await runMigrations(db);
    const counts = await seedCatalogue(db, await loadDataset(process.env.DATASET_DIR ?? "./data"));
    console.log(`Database ready: ${counts.restaurants} restaurants and ${counts.dishes} dishes.`);
  } finally {
    await pool.end();
  }
} catch (error) {
  stopWithHint(error);
}
await import("../apps/server/src/index.ts");
