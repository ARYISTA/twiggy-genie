// Shared by REST and MCP, so both accept and return the same shapes. Money is in whole rupees.
import { z } from "zod";
import { problemSchema } from "../errors/index.ts";
import { vegTypeSchema } from "./dataset.ts";
import { citySchema, dietSchema, knownAllergenSchema } from "./profile.ts";

export const MAX_QUANTITY = 50;

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

const rupees = z.number().int().positive().max(1_000_000);
const spice = z.number().int().min(0).max(5);
const allergyList = z.array(z.string().trim().min(1).max(40)).max(20);
const timestamp = z.iso.datetime();
const restaurantId = z.string().regex(/^R\d{3}$/);
const dishId = z.string().regex(/^D\d{4}$/);

// Accounts

export const addressInputSchema = z.strictObject({
  label: z.string().trim().min(1).max(40),
  line: z.string().trim().min(1).max(200),
  city: citySchema,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type AddressInput = z.infer<typeof addressInputSchema>;
export const addressSchema = addressInputSchema.extend({ id: z.uuid(), is_default: z.boolean() });
export type Address = z.infer<typeof addressSchema>;

export const profileInputSchema = z.strictObject({
  diet: dietSchema,
  allergens: allergyList,
  city: citySchema,
  budget: rupees.nullable().optional(),
});
export type ProfileInput = z.infer<typeof profileInputSchema>;
export const profileUpdateSchema = profileInputSchema
  .partial()
  .refine((change) => Object.keys(change).length > 0, "Send at least one field to change.");
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
export const profileSchema = z.object({
  email: z.string().nullable(),
  diet: dietSchema,
  allergens: z.array(z.string()),
  /** Allergies the restaurants do not report. While any is set, no dish can be ordered. */
  unverifiable_allergens: z.array(z.string()),
  city: citySchema,
  budget: z.number().int().nullable(),
  addresses: z.array(addressSchema),
});
export type Profile = z.infer<typeof profileSchema>;

const email = z.email().max(254);
export const signupInputSchema = profileInputSchema.extend({
  email,
  password: z.string().min(10).max(200),
  address: addressInputSchema.optional(),
});
export type SignupInput = z.infer<typeof signupInputSchema>;
export const loginInputSchema = z.strictObject({ email, password: z.string().min(1).max(200) });
export type LoginInput = z.infer<typeof loginInputSchema>;
export const sessionSchema = z.object({ token: z.string(), expires_at: timestamp });
export type Session = z.infer<typeof sessionSchema>;

// Catalogue

export const etaSchema = z.object({
  minutes: z.number().int(),
  prep_minutes: z.number().int(),
  travel_minutes: z.number().int(),
  distance_km: z.number(),
  /** Always true: based on straight-line distance and an assumed average speed. */
  simulated: z.literal(true),
});
export type Eta = z.infer<typeof etaSchema>;

export const deliverToSchema = z.object({
  city: citySchema,
  /** `city_reference` is the average restaurant position, used until the user saves an address. */
  location: z.enum(["saved_address", "city_reference"]),
});

export const dishSchema = z.object({
  id: dishId,
  name: z.string(),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: spice,
  /** Allergens the restaurant lists. An empty list is not a promise that the dish is allergen-free. */
  allergens: z.array(knownAllergenSchema),
  price: z.number().int(),
  rating: z.number(),
  eta: etaSchema.nullable(),
});
export type Dish = z.infer<typeof dishSchema>;

export const restaurantSchema = z.object({
  id: restaurantId,
  name: z.string(),
  city: citySchema,
  cuisine: z.string(),
  rating: z.number(),
  price_band: z.number().int(),
  open_hours: z.string(),
  accepts_orders: z.boolean(),
});
export type Restaurant = z.infer<typeof restaurantSchema>;

export const searchInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(100).optional(),
  cuisine: z.string().trim().min(1).max(40).optional(),
  veg_only: z.boolean().optional(),
  max_price: rupees.optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().positive().max(1000).optional(),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
  /** Extra restrictions for this search. They add to the profile and never replace it. */
  exclude_allergens: allergyList.optional(),
  limit: z.number().int().min(1).max(20).default(10),
});
export type SearchInput = z.input<typeof searchInputSchema>;
export const searchResultSchema = z.object({
  deliver_to: deliverToSchema,
  /** How many restaurants matched, before `limit`. */
  total: z.number().int(),
  restaurants: z.array(
    restaurantSchema.extend({ matching_dishes: z.number().int(), dishes: z.array(dishSchema) }),
  ),
  /** Dishes that matched the search but break the user's diet or allergies. */
  blocked: z.object({ count: z.number().int(), reasons: z.array(z.string()) }),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

export const menuResultSchema = z.object({
  restaurant: restaurantSchema,
  deliver_to: deliverToSchema,
  delivers_to_you: z.boolean(),
  dishes: z.array(dishSchema.extend({ can_order: z.boolean(), problems: z.array(problemSchema) })),
});
export type MenuResult = z.infer<typeof menuResultSchema>;

// Cart

export const addToCartInputSchema = z.strictObject({
  dish_id: dishId,
  quantity: z.number().int().min(0).max(MAX_QUANTITY).default(1),
  /** `add` raises the quantity. `set` replaces it, and 0 removes the dish. */
  mode: z.enum(["add", "set"]).default("add"),
  /** A cart holds one restaurant. True empties it first when the dish is from another one. */
  replace_cart: z.boolean().default(false),
});
export type AddToCartInput = z.input<typeof addToCartInputSchema>;

export const cartItemSchema = z.object({
  dish_id: dishId,
  name: z.string(),
  quantity: z.number().int(),
  unit_price: z.number().int(),
  line_total: z.number().int(),
});
export const cartSchema = z.object({
  cart_id: z.uuid().nullable(),
  version: z.number().int(),
  restaurant: z.object({ id: restaurantId, name: z.string() }).nullable(),
  items: z.array(cartItemSchema),
  total: z.number().int(),
  budget: z.number().int().nullable(),
  eta: etaSchema.nullable(),
  needs_additional_confirmation: z.boolean(),
  /** Everything that would stop this cart from being ordered now. */
  problems: z.array(problemSchema),
});
export type Cart = z.infer<typeof cartSchema>;

// Orders

export const previewInputSchema = z.strictObject({
  /** One of the user's saved addresses. The default address is used when this is left out. */
  address_id: z.uuid().optional(),
  /** A limit for this order. It can tighten the profile budget but never raise it. */
  max_total: rupees.optional(),
});
export type PreviewInput = z.infer<typeof previewInputSchema>;

export const previewSchema = z.object({
  confirmation_id: z.uuid(),
  expires_at: timestamp,
  restaurant: z.object({ id: restaurantId, name: z.string() }),
  items: z.array(cartItemSchema),
  total: z.number().int(),
  address: addressInputSchema,
  eta: etaSchema,
  needs_additional_confirmation: z.boolean(),
});
export type Preview = z.infer<typeof previewSchema>;

export const orderSchema = z.object({
  order_id: z.uuid(),
  status: orderStatusSchema,
  restaurant: z.object({ id: restaurantId, name: z.string() }),
  items: z.array(cartItemSchema),
  total: z.number().int(),
  address: addressInputSchema,
  placed_at: timestamp,
  /** Based on the simulated ETA. The demo speed setting does not change it. */
  estimated_delivery_at: timestamp,
  can_cancel: z.boolean(),
  history: z.array(z.object({ status: orderStatusSchema, at: timestamp })),
});
export type Order = z.infer<typeof orderSchema>;

export const placeOrderInputSchema = z.strictObject({ confirmation_id: z.uuid() });
export const placeOrderResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("ORDER_PLACED"), order: orderSchema }),
  /** No order exists yet. The user must confirm again, using the new confirmation id in `preview`. */
  z.object({
    result: z.literal("ADDITIONAL_CONFIRMATION_REQUIRED"),
    message: z.string(),
    preview: previewSchema,
  }),
]);
export type PlaceOrderResult = z.infer<typeof placeOrderResultSchema>;
