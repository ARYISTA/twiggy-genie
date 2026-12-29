import { connect, requireDatabaseUrl } from "../packages/commerce/src/db/client.ts";
import { loadDataset } from "../packages/commerce/src/seed/dataset.ts";
import { seedCatalogue } from "../packages/commerce/src/seed/seed.ts";
import { stopWithHint } from "../packages/commerce/src/setup.ts";

try {
  const { db, pool } = connect(requireDatabaseUrl());
  try {
    const counts = await seedCatalogue(db, await loadDataset(process.env.DATASET_DIR ?? "./data"));
    console.log(`Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes.`);
  } finally {
    await pool.end();
  }
} catch (error) {
  stopWithHint(error);
}
