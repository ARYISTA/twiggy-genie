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
  /** False when the restaurant is in another city. Its menu can be read, but nothing can be ordered. */
  delivers_to_you: z.boolean(),
});
export type Restaurant = z.infer<typeof restaurantSchema>;

const extraAllergens = allergyList
  .optional()
  .describe("Extra allergens to avoid in this request. They add to the user's profile and never replace it.");

export const searchInputSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "A dish or cuisine, such as 'paneer biryani', a full restaurant name, such as 'Chaat Hub 1', or both. Every word must match. " +
        "Use the filters for diet, allergens, spice, price and time.",
    ),
  city: citySchema
    .optional()
    .describe(
      "Leave this out to find food that can be ordered: the delivery city is the default. Another city can only be browsed; never offer its dishes for ordering.",
    ),
  cuisine: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe("Exact cuisine, such as 'Chinese' or 'Desserts'."),
  veg_only: z
    .boolean()
    .optional()
    .describe("Only vegetarian dishes. The user's own diet always applies as well."),
  jain_only: z
    .boolean()
    .optional()
    .describe("Only Jain dishes, for 'jain food'. The user's own diet always applies as well."),
  max_price: rupees.optional().describe("Highest price of one dish, in rupees."),
  min_rating: z.number().min(0).max(5).optional().describe("Lowest restaurant rating, 0 to 5."),
  max_eta_minutes: z
    .number()
    .int()
    .positive()
    .max(1000)
    .optional()
    .describe("Longest delivery time in minutes."),
  min_spice: spice.optional().describe("Lowest spice level, 0 to 5. Use 4 for 'spicy'."),
  max_spice: spice.optional().describe("Highest spice level, 0 to 5."),
  exclude_allergens: extraAllergens,
  limit: z.number().int().min(1).max(20).default(10).describe("Most restaurants to return."),
});
export type SearchInput = z.input<typeof searchInputSchema>;
/** Why a search found nothing. Only `FILTERS` can be helped by another search for the same thing. */
export const NO_MATCH_REASONS = ["UNKNOWN_NAME", "NOT_IN_CITY", "CLOSED", "BLOCKED", "FILTERS"] as const;
export const searchResultSchema = z.object({
  deliver_to: deliverToSchema,
  /** Only when another city was browsed: nothing in this result can be ordered. */
  notice: z.string().optional(),
  /** How many restaurants matched, before `limit`. */
  total: z.number().int(),
  restaurants: z.array(
    restaurantSchema.extend({ matching_dishes: z.number().int(), dishes: z.array(dishSchema) }),
  ),
  /** Dishes that matched the search but break the user's diet or allergies. */
  blocked: z.object({
    count: z.number().int(),
    reasons: z.array(z.string()),
    /** The same reasons for programs, which must not read the dish out of a sentence. */
    problems: z.array(problemSchema.omit({ details: true }).extend({ dish: z.string() })),
  }),
  /** How the words of `query` and `cuisine` were read: the name that was looked up, and the words that became filters. */
  understood: z
    .object({
      /** Compared with dish names and cuisines only, never with a restaurant's name. */
      dish: z.string().nullable(),
      restaurant: z.string().optional(),
      cuisine: z.string().optional(),
      veg_only: z.literal(true).optional(),
      jain_only: z.literal(true).optional(),
      min_spice: spice.optional(),
      max_spice: spice.optional(),
      exclude_allergens: z.array(z.string()).optional(),
    })
    .optional(),
  /** Only when nothing was found. */
  no_match: z
    .object({
      reason: z.enum(NO_MATCH_REASONS),
      message: z.string(),
      /** Similar dishes that this user can order now. Never the dish that was asked for, so ask before adding one. */
      alternatives: z.array(
        dishSchema.extend({ restaurant: restaurantSchema.pick({ id: true, name: true, cuisine: true }) }),
      ),
    })
    .optional(),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

export const menuInputSchema = z.strictObject({
  restaurant_id: restaurantId.describe("Restaurant id, such as R001."),
});
export const menuResultSchema = z.object({
  restaurant: restaurantSchema,
  deliver_to: deliverToSchema,
  /** Only for a restaurant in another city: nothing on this menu can be ordered. */
  notice: z.string().optional(),
  dishes: z.array(dishSchema.extend({ can_order: z.boolean(), problems: z.array(problemSchema) })),
});
export type MenuResult = z.infer<typeof menuResultSchema>;

// Cart

/** Details of `CART_HAS_OTHER_RESTAURANT`: what would be replaced, read while the cart was locked. */
export const otherRestaurantSchema = z.object({
  cart_id: z.uuid(),
  version: z.number().int(),
  restaurant: z.object({ id: restaurantId, name: z.string() }),
  new_restaurant: z.object({ id: restaurantId, name: z.string() }),
  dish_name: z.string(),
  quantity: z.number().int(),
  /** Everything that would leave the cart. */
  items: z.array(z.object({ name: z.string(), quantity: z.number().int() })),
});

export const addToCartInputSchema = z.strictObject({
  dish_id: dishId.describe("Dish id, such as D0001."),
  quantity: z
    .number()
    .int()
    .min(0)
    .max(MAX_QUANTITY)
    .optional()
    .describe(
      "How many to add, or to have with mode 'set'. Default 1, or in a swap the old dish's quantity.",
    ),
  mode: z
    .enum(["add", "set"])
    .default("add")
    .describe(
      "'add' raises the quantity. 'set' replaces it: use it for 'make it two', or with 0 to remove a dish.",
    ),
  replaces_dish_id: dishId
    .optional()
    .describe(
      "Swaps in one step: removes this dish from the cart and adds dish_id instead. If anything fails, the cart stays as it was.",
    ),
  max_total: rupees
    .optional()
    .describe("Changes nothing and fails with OVER_BUDGET if the cart would cost more than this."),
  replace_cart: z
    .boolean()
    .default(false)
    .describe("A cart holds one restaurant. True empties it first. Use only after the user agrees."),
  expected_cart: z
    .strictObject({
      cart_id: z.uuid(),
      version: z.number().int().min(0),
      restaurant_id: restaurantId.optional().describe("The restaurant of the dish."),
    })
    .optional()
    .describe("Changes nothing and fails with CART_CHANGED unless the cart is still exactly this one."),
  exclude_allergens: extraAllergens,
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
  address_id: z
    .uuid()
    .optional()
    .describe("One of the user's saved addresses. Leave out to use the default."),
  max_total: rupees
    .optional()
    .describe(
      "The user's limit for this order, such as 300 for 'under ₹300'. It cannot raise the profile budget.",
    ),
  exclude_allergens: extraAllergens,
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

/** How much faster than normal a user may run the simulator for one order. */
export const DEMO_SPEEDS = [1, 2, 5] as const;
export const demoSpeedSchema = z.literal(DEMO_SPEEDS);
export type DemoSpeed = z.infer<typeof demoSpeedSchema>;
export const orderSpeedInputSchema = z.strictObject({ speed: demoSpeedSchema });
/** `from` is the status that the user sees, so that a repeated request cannot skip two steps. */
export const orderSkipInputSchema = z.strictObject({
  from: orderStatusSchema.exclude(["DELIVERED", "CANCELLED"]),
});
/** An order for the tracking page. Only the web app's REST routes give it; the MCP tools keep `orderSchema`. */
export const trackedOrderSchema = orderSchema.extend({
  demo: z.object({
    speed: demoSpeedSchema,
    /** `SIMULATOR_SPEED` when the order was placed. Both speeds apply together. */
    server_speed: z.number(),
    /** True from the first time the simulation ran faster than normal, also after a return to normal speed. */
    accelerated: z.boolean(),
    /**
     * The current status at the current speed: when it ends, and the start that makes progress a straight line between
     * the two. After a change of speed that start is not when the status began; `history` has that time.
     */
    stage: z.object({ from: timestamp, to: timestamp }).nullable(),
  }),
});
export type TrackedOrder = z.infer<typeof trackedOrderSchema>;

export const placeOrderInputSchema = z.strictObject({
  confirmation_id: z
    .uuid()
    .describe("The confirmation_id from the latest preview, after the user said yes to it."),
});
export const placeOrderResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("ORDER_PLACED"), order: orderSchema }),
  /** No order exists yet. The user must confirm again, using the new confirmation id in `preview`. */
  z.object({
    result: z.literal("ADDITIONAL_CONFIRMATION_REQUIRED"),
    message: z.string(),
    preview: previewSchema,
  }),
]);
/** MCP output schemas must be one object, so this describes both results of `placeOrderResultSchema` together. */
export const placeOrderOutputSchema = z.object({
  result: z
    .enum(["ORDER_PLACED", "ADDITIONAL_CONFIRMATION_REQUIRED"])
    .describe("Only ORDER_PLACED means that an order exists."),
  order: orderSchema.optional(),
  message: z.string().optional(),
  preview: previewSchema.optional(),
});
export const trackOrderInputSchema = z.strictObject({
  order_id: z.uuid().optional().describe("Leave out for the user's most recent order."),
});
export const cancelOrderInputSchema = z.strictObject({ order_id: z.uuid().describe("The order to cancel.") });

// Account

/** What an assistant needs to know about its user. The email and the coordinates are left out: nobody orders with them. */
export const accountSchema = profileSchema.omit({ email: true, addresses: true }).extend({
  addresses: z.array(addressSchema.omit({ lat: true, lng: true })),
  /** Newest first. `track_order` gives the rest of an order. */
  recent_orders: z.array(
    orderSchema
      .pick({ order_id: true, status: true, total: true, placed_at: true, can_cancel: true })
      .extend({
        restaurant: z.string(),
        items: z.array(cartItemSchema.pick({ name: true, quantity: true })),
      }),
  ),
});
export type Account = z.infer<typeof accountSchema>;

// Evaluation

/** `POST /api/eval/token`, fixed by the competition brief. */
export const evalTokenInputSchema = z.object({
  diet: dietSchema,
  allergens: allergyList,
  city: citySchema,
  budget: rupees.nullable().optional(),
});
export const evalTokenResponseSchema = z.strictObject({ token: z.string() });

export type PlaceOrderResult = z.infer<typeof placeOrderResultSchema>;
