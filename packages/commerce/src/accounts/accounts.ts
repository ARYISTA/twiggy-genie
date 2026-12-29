import { and, asc, eq, gt, isNull } from "drizzle-orm";
import {
  type Address,
  type AddressInput,
  citySchema,
  type LoginInput,
  type Profile,
  type ProfileInput,
  type ProfileUpdate,
  type Session,
  type SignupInput,
} from "@twiggy/contracts";
import {
  type Commerce,
  type Executor,
  getUser,
  type Transaction,
  type User,
  withUserLock,
} from "../context.ts";
import { accessTokens, addresses, orders, quotes, users } from "../db/schema.ts";
import { distanceKm } from "../delivery/eta.ts";
import { cityReference, type SavedAddress } from "../delivery/location.ts";
import { CommerceError } from "../errors.ts";
import { resolveAllergens } from "../policy/policy.ts";
import { hashPassword, hashToken, newToken, verifyPassword } from "./credentials.ts";

const SESSION_DAYS = 7;
/** Farther than this from the city's restaurants means the coordinates and the city do not match. */
const CITY_RADIUS_KM = 50;

async function issueToken(ctx: Commerce, db: Executor, userId: string): Promise<Session> {
  const token = newToken();
  const expiresAt = new Date(ctx.now().getTime() + SESSION_DAYS * 24 * 60 * 60_000);
  await db.insert(accessTokens).values({ userId, tokenHash: hashToken(token), expiresAt });
  return { token, expires_at: expiresAt.toISOString() };
}

const profileColumns = (input: ProfileInput) => ({
  diet: input.diet,
  allergens: input.allergens,
  city: input.city,
  budgetRupees: input.budget ?? null,
});

const isDuplicateEmail = (error: unknown) =>
  (error as { cause?: { constraint?: string } }).cause?.constraint === "users_email_unique";

export async function signUp(ctx: Commerce, input: SignupInput): Promise<Session> {
  const passwordHash = await hashPassword(input.password);
  try {
    return await ctx.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ ...profileColumns(input), email: input.email.toLowerCase(), passwordHash })
        .returning();
      if (input.address) await insertAddress(tx, user!, input.address);
      return issueToken(ctx, tx, user!.id);
    });
  } catch (error) {
    if (isDuplicateEmail(error))
      throw new CommerceError("EMAIL_TAKEN", "An account with this email already exists.");
    throw error;
  }
}

/** A new user for automated evaluation, with a default address at the city's reference point. */
export function createEvalUser(ctx: Commerce, input: ProfileInput): Promise<Session> {
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ ...profileColumns(input), isEval: true })
      .returning();
    await insertAddress(tx, user!, {
      label: "Evaluation reference point",
      line: `${input.city} city reference point (simulated, not a real address)`,
      city: input.city,
      ...(await cityReference(tx, input.city)),
    });
    return issueToken(ctx, tx, user!.id);
  });
}

export async function logIn(ctx: Commerce, input: LoginInput): Promise<Session> {
  const [user] = await ctx.db.select().from(users).where(eq(users.email, input.email.toLowerCase()));
  if (!(await verifyPassword(input.password, user?.passwordHash)) || !user) {
    throw new CommerceError("UNAUTHENTICATED", "The email or password is wrong.");
  }
  return issueToken(ctx, ctx.db, user.id);
}

/** The only way a request gets a user id. */
export async function authenticate(
  ctx: Commerce,
  token: string,
): Promise<{ userId: string; expiresAt: Date }> {
  const [row] = await ctx.db
    .select({ userId: accessTokens.userId, expiresAt: accessTokens.expiresAt })
    .from(accessTokens)
    .where(
      and(
        eq(accessTokens.tokenHash, hashToken(token)),
        isNull(accessTokens.revokedAt),
        gt(accessTokens.expiresAt, ctx.now()),
      ),
    );
  if (!row) throw new CommerceError("UNAUTHENTICATED", "Sign in again: this token is not valid.");
  return row;
}

export async function logOut(ctx: Commerce, token: string): Promise<void> {
  await ctx.db
    .update(accessTokens)
    .set({ revokedAt: ctx.now() })
    .where(and(eq(accessTokens.tokenHash, hashToken(token)), isNull(accessTokens.revokedAt)));
}

/**
 * Removes a user and everything that belongs to them. Orders and quotes go first, because the database does not let a
 * quote's cart or address, or an order's quote, be deleted before it. All else goes with the user.
 */
export const deleteUser = (ctx: Commerce, userId: string): Promise<void> =>
  withUserLock(ctx, userId, async (tx) => {
    await tx.delete(orders).where(eq(orders.userId, userId));
    await tx.delete(quotes).where(eq(quotes.userId, userId));
    await tx.delete(users).where(eq(users.id, userId));
  });

const toAddress = (a: SavedAddress): Address => ({
  id: a.id,
  label: a.label,
  line: a.line,
  city: citySchema.parse(a.city),
  lat: a.lat,
  lng: a.lng,
  is_default: a.isDefault,
});

async function readProfile(db: Executor, user: User): Promise<Profile> {
  const saved = await db
    .select()
    .from(addresses)
    .where(eq(addresses.userId, user.id))
    .orderBy(asc(addresses.createdAt), asc(addresses.id));
  return {
    email: user.email,
    diet: user.diet,
    allergens: user.allergens,
    unverifiable_allergens: resolveAllergens(user.allergens).unverifiable,
    city: citySchema.parse(user.city),
    budget: user.budgetRupees,
    addresses: saved.map(toAddress),
  };
}

export const getProfile = async (ctx: Commerce, userId: string) =>
  readProfile(ctx.db, await getUser(ctx.db, userId));

/** The only place where a budget, diet or allergy can be changed. */
export const updateProfile = (ctx: Commerce, userId: string, change: ProfileUpdate) =>
  withUserLock(ctx, userId, async (tx) => {
    const [user] = await tx
      .update(users)
      .set({
        ...(change.diet !== undefined && { diet: change.diet }),
        ...(change.allergens !== undefined && { allergens: change.allergens }),
        ...(change.city !== undefined && { city: change.city }),
        ...(change.budget !== undefined && { budgetRupees: change.budget }),
      })
      .where(eq(users.id, userId))
      .returning();
    return readProfile(tx, user!);
  });

/** Saved addresses are never edited, so a quote or order always refers to the place the user saw. */
async function insertAddress(tx: Transaction, user: User, input: AddressInput): Promise<SavedAddress> {
  if (distanceKm(input, await cityReference(tx, input.city)) > CITY_RADIUS_KM) {
    throw new CommerceError("ADDRESS_OUTSIDE_CITY", `These coordinates are not in ${input.city}.`);
  }
  await tx.update(addresses).set({ isDefault: false }).where(eq(addresses.userId, user.id));
  const [saved] = await tx
    .insert(addresses)
    .values({ ...input, userId: user.id, isDefault: true })
    .returning();
  return saved!;
}

/** Saves an address and makes it the default. */
export const addAddress = (ctx: Commerce, userId: string, input: AddressInput) =>
  withUserLock(ctx, userId, async (tx, user) => toAddress(await insertAddress(tx, user, input)));
