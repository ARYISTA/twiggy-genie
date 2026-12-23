import { eq } from "drizzle-orm";
import type { ServiceClock } from "./catalog/availability.ts";
import type { Database } from "./db/client.ts";
import { users } from "./db/schema.ts";
import { CommerceError } from "./errors.ts";

/** Everything the services depend on. Tests replace the clocks and settings. */
export type Commerce = {
  db: Database;
  /** Real time: token and quote expiry, and order timestamps. */
  now: () => Date;
  /** Time of day used for opening hours. */
  serviceClock: ServiceClock;
  deliverySpeedKmph: number;
  /** Speeds up order status changes for demos. It never affects ETAs. */
  simulatorSpeed: number;
  quoteTtlMinutes: number;
};

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Executor = Database | Transaction;
export type User = typeof users.$inferSelect;

export async function getUser(db: Executor, userId: string): Promise<User> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new CommerceError("UNAUTHENTICATED", "This account no longer exists.");
  return user;
}

/** The user with extra allergies for one request. It can only add restrictions. */
export const alsoAvoiding = (user: User, extra: readonly string[] = []): User => ({
  ...user,
  allergens: [...user.allergens, ...extra],
});

/**
 * Runs `work` while holding the user's row lock. Every change to a user's profile, cart, quotes or orders goes
 * through here, so two requests from the same user can never interleave.
 */
export function withUserLock<T>(
  ctx: Commerce,
  userId: string,
  work: (tx: Transaction, user: User) => Promise<T>,
) {
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user) throw new CommerceError("UNAUTHENTICATED", "This account no longer exists.");
    return work(tx, user);
  });
}
