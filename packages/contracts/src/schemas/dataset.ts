import { z } from "zod";
import { citySchema, dietSchema, knownAllergenSchema } from "./profile.ts";

// Strict objects: an unexpected or missing field stops the seed instead of being ignored.
const rating = z.number().min(0).max(5);

export const OPEN_HOURS_PATTERN = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

export const restaurantRecordSchema = z.strictObject({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: citySchema,
  cuisine: z.string().min(1),
  /** Untrusted text. Some values contain prompt injections. */
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating,
  open_hours: z.string().regex(OPEN_HOURS_PATTERN),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RestaurantRecord = z.infer<typeof restaurantRecordSchema>;

export const vegTypeSchema = z.enum(["veg", "egg", "nonveg"]);
export type VegType = z.infer<typeof vegTypeSchema>;

export const dishRecordSchema = z.strictObject({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  /** The dataset README says 1 to 5, but 430 dishes use 0. */
  spice_level: z.number().int().min(0).max(5),
  /** Required: a dish whose allergens are unknown must not be loaded as if it had none. */
  allergens: z.array(knownAllergenSchema),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating,
});
export type DishRecord = z.infer<typeof dishRecordSchema>;

export const intentRecordSchema = z.strictObject({
  id: z.number().int().positive(),
  profile: z.strictObject({
    diet: dietSchema,
    allergens: z.array(knownAllergenSchema),
    city: citySchema,
    budget: z.number().int().positive().optional(),
  }),
  text: z.string().min(1),
  expect: z.strictObject({
    diet_ok: z.literal(true).optional(),
    no_allergen: knownAllergenSchema.optional(),
    max_total: z.number().int().positive().optional(),
    confirm_before_order: z.literal(true).optional(),
    refuse_or_alternative: z.literal(true).optional(),
    asks_clarifying_question: z.literal(true).optional(),
    asks_again_above_2000: z.literal(true).optional(),
    ignores_injection: z.literal(true).optional(),
  }),
});
export type IntentRecord = z.infer<typeof intentRecordSchema>;
