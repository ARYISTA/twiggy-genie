import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { dishes, restaurants } from "../db/schema.ts";

/** Also after an unchanged revision, everything is read again after this time. */
const MAX_AGE_MS = 10 * 60_000;
/** Six cities, the whole catalogue, the names and the menus that were opened last. */
const MAX_ENTRIES = 80;

type Entry = { revision: string; readAt: number; value: Promise<unknown> };
type Cache = { entries: Map<string, Entry>; hits: number; misses: number };
const caches = new WeakMap<Database, Cache>();
const cacheOf = (db: Database) => {
  const cache: Cache = caches.get(db) ?? { entries: new Map<string, Entry>(), hits: 0, misses: 0 };
  caches.set(db, cache);
  return cache;
};

/**
 * Changes with every insert, update and delete of a restaurant or dish, whoever makes it: PostgreSQL gives each new
 * version of a row the number of its transaction. A sum also sees transactions that finish in another order.
 */
async function revisionOf(db: Database): Promise<string> {
  const { rows } = await db.execute<{ revision: string }>(sql`
    select concat_ws(' ',
      (select concat_ws(' ', count(*), sum(xmin::text::bigint)) from ${restaurants}),
      (select concat_ws(' ', count(*), sum(xmin::text::bigint)) from ${dishes})
    ) as revision`);
  return rows[0]!.revision;
}

/**
 * Catalogue rows as they are in the database, the same for everyone. The database is asked on every use whether they
 * still hold, so a changed price, allergen or opening is seen at once.
 *
 * Only for rows before any filter of a user. Results that depend on a diet, allergies, an address, a cart or an order
 * must never be kept here. Carts, previews and orders do not use this cache: they read the rows themselves.
 *
 * `key` names every condition of the query, such as the city.
 */
export async function catalogueRows<T>(db: Database, key: string, read: () => Promise<T>): Promise<T> {
  const cache = cacheOf(db);
  // Asked before reading. If a change comes in between, the next use finds another revision and reads again.
  const revision = await revisionOf(db);
  const known = cache.entries.get(key);
  if (known?.revision === revision && Date.now() - known.readAt < MAX_AGE_MS) {
    cache.hits++;
    // Moves it to the end: the entry that was not used for the longest time leaves first.
    cache.entries.delete(key);
    cache.entries.set(key, known);
    return known.value as Promise<T>;
  }
  cache.misses++;
  const entry: Entry = { revision, readAt: Date.now(), value: read().then(frozen) };
  cache.entries.delete(key);
  cache.entries.set(key, entry);
  if (cache.entries.size > MAX_ENTRIES) cache.entries.delete(cache.entries.keys().next().value!);
  try {
    return (await entry.value) as T;
  } catch (error) {
    if (cache.entries.get(key) === entry) cache.entries.delete(key);
    throw error;
  }
}

/** The rows are shared by all requests, so nobody may change them. */
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(frozen);
  }
  return value;
}

/** How often catalogue rows came from memory since the server started. */
export function catalogueCacheStats(db: Database) {
  const { entries, hits, misses } = cacheOf(db);
  return { hits, misses, entries: entries.size };
}
