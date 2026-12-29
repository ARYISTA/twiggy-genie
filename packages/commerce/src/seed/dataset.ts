import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  type DishRecord,
  dishRecordSchema,
  type IntentRecord,
  intentRecordSchema,
  type RestaurantRecord,
  restaurantRecordSchema,
} from "@twiggy/contracts";
import { z } from "zod";
import { SetupError } from "../errors.ts";
import manifest from "./dataset-manifest.json" with { type: "json" };

export { manifest };

export type Dataset = { restaurants: RestaurantRecord[]; dishes: DishRecord[]; intents: IntentRecord[] };

export class DatasetError extends SetupError {
  override name = "DatasetError";
}

export const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export function assertChecksum(file: keyof typeof manifest.files, data: Uint8Array) {
  if (sha256(data) !== manifest.files[file]) {
    throw new DatasetError(`${file} does not match the published dataset. Run "npm run data:fetch".`);
  }
}

/** Counts, unique ids and references. Exported so tests can check it without altering the real files. */
export function assertConsistent({ restaurants, dishes, intents }: Dataset) {
  const { counts } = manifest;
  for (const [name, rows, expected] of [
    ["restaurants", restaurants, counts.restaurants],
    ["dishes", dishes, counts.dishes],
    ["intents", intents, counts.intents],
  ] as const) {
    if (rows.length !== expected)
      throw new DatasetError(`Expected ${expected} ${name}, found ${rows.length}.`);
    if (new Set(rows.map((r) => r.id)).size !== rows.length)
      throw new DatasetError(`Duplicate ids in ${name}.`);
  }
  const perRestaurant = new Map(restaurants.map((r) => [r.id, 0]));
  for (const dish of dishes) {
    const n = perRestaurant.get(dish.restaurant_id);
    if (n === undefined)
      throw new DatasetError(`${dish.id} refers to unknown restaurant ${dish.restaurant_id}.`);
    perRestaurant.set(dish.restaurant_id, n + 1);
  }
  for (const [id, n] of perRestaurant) {
    if (n !== counts.dishesPerRestaurant) {
      throw new DatasetError(`${id} has ${n} dishes, expected ${counts.dishesPerRestaurant}.`);
    }
  }
}

/** Reads the untouched competition files and refuses anything that is not exactly the published version. */
export async function loadDataset(dir: string): Promise<Dataset> {
  const read = async <T>(file: keyof typeof manifest.files, schema: z.ZodType<T>): Promise<T[]> => {
    const data = await readFile(path.join(dir, file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      throw new DatasetError(
        `${file} is missing in ${path.resolve(dir)}. Run "npm run data:fetch", or correct DATASET_DIR.`,
      );
    });
    assertChecksum(file, data);
    return z.array(schema).parse(JSON.parse(data.toString("utf8")));
  };
  const [restaurants, dishes, intents] = await Promise.all([
    read("restaurants.json", restaurantRecordSchema),
    read("dishes.json", dishRecordSchema),
    read("intents.json", intentRecordSchema),
  ]);
  const dataset = { restaurants, dishes, intents };
  assertConsistent(dataset);
  return dataset;
}
