import path from "node:path";
import { sql } from "drizzle-orm";
import type { ErrorCode, ProfileInput } from "@twiggy/contracts";
import {
  authenticate,
  type Commerce,
  CommerceError,
  createEvalUser,
  fixedServiceClock,
} from "../../packages/commerce/src/index.ts";
import { loadDataset } from "../../packages/commerce/src/seed/dataset.ts";
import { seedCatalogue } from "../../packages/commerce/src/seed/seed.ts";
import { createTestDatabase } from "./database.ts";

/** Today at 19:00 in India. Not a fixed day: the MCP library compares a token's expiry with the real clock. */
export const START = new Date(new Date().setUTCHours(13, 30, 0, 0));

/** A seeded database with a clock that moves only when a test moves it. */
export async function createTestCommerce() {
  const database = await createTestDatabase();
  await seedCatalogue(
    database.db,
    await loadDataset(process.env.DATASET_DIR ?? path.resolve(import.meta.dirname, "../../data")),
  );
  let now = START;
  const ctx: Commerce = {
    db: database.db,
    now: () => now,
    serviceClock: fixedServiceClock("19:00"),
    deliverySpeedKmph: 25,
    simulatorSpeed: 1,
    quoteTtlMinutes: 10,
  };
  const newUser = async (profile: Partial<ProfileInput> = {}) => {
    const input = { diet: "nonveg" as const, allergens: [], city: "Bengaluru" as const, ...profile };
    return (await authenticate(ctx, (await createEvalUser(ctx, input)).token)).userId;
  };
  return {
    ctx,
    newUser,
    /**
     * Opens every pooled connection. Without this, the first request can finish while the others are still
     * connecting, and a "parallel" test would pass without any overlap.
     */
    warmUp: () =>
      Promise.all(Array.from({ length: 10 }, () => database.db.execute(sql`select pg_sleep(0.05)`))),
    advance: (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000)),
    drop: database.drop,
  };
}
export type TestCommerce = Awaited<ReturnType<typeof createTestCommerce>>;

export async function expectError(work: Promise<unknown>, code: ErrorCode): Promise<CommerceError> {
  const error = await work.then(
    () => new Error("Expected a failure, but the call succeeded."),
    (e: unknown) => e as Error,
  );
  if (!(error instanceof CommerceError)) throw error;
  if (error.code !== code) throw new Error(`Expected ${code}, got ${error.code}: ${error.message}`);
  return error;
}
