import { avg, desc, eq } from "drizzle-orm";
import { CITIES, type City, citySchema } from "@twiggy/contracts";
import type { Commerce, Executor, User } from "../context.ts";
import { addresses, restaurants } from "../db/schema.ts";
import type { Point } from "./eta.ts";

export type SavedAddress = typeof addresses.$inferSelect;
export type DeliveryLocation = Point & { city: City; address: SavedAddress | null };

/** Average restaurant position in a city, rounded so it is identical every time. Not a real address. */
export async function cityReference(db: Executor, city: string): Promise<Point> {
  const [row] = await db
    .select({ lat: avg(restaurants.lat), lng: avg(restaurants.lng) })
    .from(restaurants)
    .where(eq(restaurants.city, city));
  if (!row?.lat || !row.lng) throw new Error(`No restaurants in ${city}. Has the catalogue been seeded?`);
  return { lat: Number(Number(row.lat).toFixed(4)), lng: Number(Number(row.lng).toFixed(4)) };
}

/** The reference point of every city, for an address without exact coordinates. */
export async function cityCentres({ db }: Commerce): Promise<({ name: City } & Point)[]> {
  return Promise.all(CITIES.map(async (name) => ({ name, ...(await cityReference(db, name)) })));
}

/** The default saved address, then any saved address, then the reference point of the profile city. */
export async function deliveryLocation(db: Executor, user: User): Promise<DeliveryLocation> {
  const [address] = await db
    .select()
    .from(addresses)
    .where(eq(addresses.userId, user.id))
    .orderBy(desc(addresses.isDefault), desc(addresses.createdAt), addresses.id)
    .limit(1);
  if (address) return { lat: address.lat, lng: address.lng, city: citySchema.parse(address.city), address };
  return { ...(await cityReference(db, user.city)), city: citySchema.parse(user.city), address: null };
}

export const describeLocation = (location: DeliveryLocation) => ({
  city: location.city,
  location: location.address ? ("saved_address" as const) : ("city_reference" as const),
});
