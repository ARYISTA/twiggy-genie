import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import {
  type AddressInput,
  citySchema,
  type Preview,
  type PreviewInput,
  previewInputSchema,
} from "@twiggy/contracts";
import { evaluateCart, type EvaluatedCart, toCartItems } from "../cart/evaluate.ts";
import { alsoAvoiding, type Commerce, type Transaction, type User, withUserLock } from "../context.ts";
import { type AddressSnapshot, addresses, type ItemSnapshot, quotes } from "../db/schema.ts";
import { deliveryLocation, type DeliveryLocation, type SavedAddress } from "../delivery/location.ts";
import { CommerceError, throwIfProblems } from "../errors.ts";
import { needsAdditionalConfirmation, type PricedLine } from "../pricing/pricing.ts";

export type QuoteRow = typeof quotes.$inferSelect;
type OrderableCart = EvaluatedCart & {
  cart: NonNullable<EvaluatedCart["cart"]>;
  restaurant: NonNullable<EvaluatedCart["restaurant"]>;
  eta: NonNullable<EvaluatedCart["eta"]>;
};

export const addressSnapshot = (a: SavedAddress): AddressSnapshot => ({
  label: a.label,
  line: a.line,
  city: a.city,
  lat: a.lat,
  lng: a.lng,
});
export const toAddressInput = (a: AddressSnapshot): AddressInput => ({
  ...a,
  city: citySchema.parse(a.city),
});

export const itemSnapshot = (lines: readonly PricedLine[]): ItemSnapshot[] =>
  lines.map((l) => ({
    dishId: l.dishId,
    name: l.name,
    quantity: l.quantity,
    unitPriceRupees: l.priceRupees,
  }));

async function savedLocation(tx: Transaction, userId: string, addressId: string): Promise<DeliveryLocation> {
  const [address] = await tx
    .select()
    .from(addresses)
    .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)));
  if (!address) throw new CommerceError("NOT_FOUND", "You have no saved address with this id.");
  return { lat: address.lat, lng: address.lng, city: citySchema.parse(address.city), address };
}

/** Throws unless every rule allows this cart to be ordered right now. */
function assertOrderable(evaluated: EvaluatedCart): OrderableCart {
  throwIfProblems(evaluated.problems);
  const { cart, restaurant, eta } = evaluated;
  if (!cart || !restaurant || !eta) throw new Error("A cart without problems must be complete.");
  return { ...evaluated, cart, restaurant, eta };
}

async function insertQuote(
  ctx: Commerce,
  tx: Transaction,
  user: User,
  cart: OrderableCart,
  address: SavedAddress,
  parent?: QuoteRow,
): Promise<Preview> {
  const again = needsAdditionalConfirmation(cart.total);
  const expiresAt = new Date(ctx.now().getTime() + ctx.quoteTtlMinutes * 60_000);
  const [quote] = await tx
    .insert(quotes)
    .values({
      userId: user.id,
      cartId: cart.cart.id,
      cartVersion: cart.cart.version,
      restaurantId: cart.restaurant.id,
      addressId: address.id,
      address: addressSnapshot(address),
      items: itemSnapshot(cart.lines),
      totalRupees: cart.total,
      stage: parent ? "high_value_final" : again ? "high_value_first" : "standard",
      parentQuoteId: parent?.id ?? null,
      expiresAt,
      createdAt: ctx.now(),
    })
    .returning();
  return {
    confirmation_id: quote!.id,
    expires_at: expiresAt.toISOString(),
    restaurant: { id: cart.restaurant.id, name: cart.restaurant.name },
    items: toCartItems(cart.lines),
    total: cart.total,
    address: toAddressInput(addressSnapshot(address)),
    eta: cart.eta,
    needs_additional_confirmation: again && !parent,
  };
}

/** Checks the cart and returns what the user must confirm. It replaces any earlier unused preview. */
export function previewOrder(ctx: Commerce, userId: string, rawInput: PreviewInput): Promise<Preview> {
  const input = previewInputSchema.parse(rawInput);
  return withUserLock(ctx, userId, async (tx, profile) => {
    const user = alsoAvoiding(profile, input.exclude_allergens);
    const location = input.address_id
      ? await savedLocation(tx, userId, input.address_id)
      : await deliveryLocation(tx, user);
    const cart = assertOrderable(
      await evaluateCart(ctx, tx, user, location, { maxTotal: input.max_total, lockCatalogue: true }),
    );
    if (!location.address) {
      throw new CommerceError("ADDRESS_REQUIRED", "Save a delivery address in your profile before ordering.");
    }
    await tx
      .update(quotes)
      .set({ state: "superseded" })
      .where(and(eq(quotes.userId, userId), eq(quotes.state, "pending")));
    return insertQuote(ctx, tx, user, cart, location.address);
  });
}

/**
 * Finds the quote and proves that it still describes reality: owner, state, expiry, cart version, address, items,
 * prices, availability, diet, allergies and budget. The caller must hold the user lock.
 */
export async function revalidateQuote(ctx: Commerce, tx: Transaction, user: User, confirmationId: string) {
  const [quote] = await tx
    .select()
    .from(quotes)
    .where(and(eq(quotes.id, confirmationId), eq(quotes.userId, user.id)));
  // Another user's id gets the same answer as one that never existed.
  if (!quote) throw new CommerceError("CONFIRMATION_INVALID", "This confirmation id is not valid.");
  if (quote.state === "consumed") {
    throw new CommerceError("CONFIRMATION_USED", "This confirmation id was already used.");
  }
  if (quote.state === "superseded") {
    throw new CommerceError("CONFIRMATION_REPLACED", "A newer preview replaced this confirmation id.");
  }
  if (ctx.now() >= quote.expiresAt) {
    throw new CommerceError(
      "CONFIRMATION_EXPIRED",
      "This confirmation id has expired. Preview the order again.",
    );
  }

  const location = await savedLocation(tx, user.id, quote.addressId);
  const evaluated = await evaluateCart(ctx, tx, user, location, { lockCatalogue: true });
  if (evaluated.cart?.id !== quote.cartId || evaluated.cart.version !== quote.cartVersion) {
    throw new CommerceError("CART_CHANGED", "The cart changed after the preview. Preview the order again.");
  }
  const cart = assertOrderable(evaluated);
  if (cart.total !== quote.totalRupees || !isDeepStrictEqual(itemSnapshot(cart.lines), quote.items)) {
    throw new CommerceError(
      "PRICE_CHANGED",
      "A price or dish changed after the preview. Preview the order again.",
      {
        previous_total: quote.totalRupees,
        total: cart.total,
      },
    );
  }
  if (!isDeepStrictEqual(addressSnapshot(location.address!), quote.address)) {
    throw new CommerceError("CONFIRMATION_INVALID", "The delivery address changed. Preview the order again.");
  }
  return { quote, cart, address: location.address! };
}

/** Uses up the first confirmation of an order above ₹2,000 and issues the second one. */
export const issueFinalQuote = (
  ctx: Commerce,
  tx: Transaction,
  user: User,
  { quote, cart, address }: Awaited<ReturnType<typeof revalidateQuote>>,
) => insertQuote(ctx, tx, user, cart, address, quote);
