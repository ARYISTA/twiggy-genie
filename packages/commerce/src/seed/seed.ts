import { count, getTableColumns, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Database } from "../db/client.ts";
import { dishes, restaurants } from "../db/schema.ts";
import { type Dataset, DatasetError } from "./dataset.ts";

const BATCH = 500;

/** Every column takes the incoming value when the id already exists. */
const overwrite = (table: PgTable) =>
  Object.fromEntries(
    Object.entries(getTableColumns(table))
      .filter(([key]) => key !== "id")
      .map(([key, column]) => [key, sql.raw(`excluded."${column.name}"`)]),
  );

/**
 * Loads the catalogue in one transaction. Safe to repeat: existing rows are reset to the dataset values.
 * If the final counts are not exact, everything is rolled back.
 */
export async function seedCatalogue(db: Database, data: Dataset) {
  return db.transaction(async (tx) => {
    await tx
      .insert(restaurants)
      .values(
        data.restaurants.map((r) => ({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        })),
      )
      .onConflictDoUpdate({ target: restaurants.id, set: overwrite(restaurants) });

    for (let i = 0; i < data.dishes.length; i += BATCH) {
      await tx
        .insert(dishes)
        .values(
          data.dishes.slice(i, i + BATCH).map((d) => ({
            id: d.id,
            restaurantId: d.restaurant_id,
            name: d.name,
            vegType: d.veg_type,
            jainFriendly: d.jain_friendly,
            spiceLevel: d.spice_level,
            allergens: d.allergens,
            priceRupees: d.price,
            prepMinutes: d.prep_minutes,
            rating: d.rating,
          })),
        )
        .onConflictDoUpdate({ target: dishes.id, set: overwrite(dishes) });
    }

    const [r] = await tx.select({ n: count() }).from(restaurants);
    const [d] = await tx.select({ n: count() }).from(dishes);
    const counts = { restaurants: r?.n ?? 0, dishes: d?.n ?? 0 };
    if (counts.restaurants !== data.restaurants.length || counts.dishes !== data.dishes.length) {
      throw new DatasetError(
        `The catalogue holds ${counts.restaurants} restaurants and ${counts.dishes} dishes, ` +
          `expected ${data.restaurants.length} and ${data.dishes.length}. Nothing was changed.`,
      );
    }
    return counts;
  });
}
