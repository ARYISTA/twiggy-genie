import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { DIETS, KNOWN_ALLERGENS, type KnownAllergen, ORDER_STATUSES } from "@twiggy/contracts";

export const dietEnum = pgEnum("diet", DIETS);
export const allergenEnum = pgEnum("allergen", KNOWN_ALLERGENS);
export const vegTypeEnum = pgEnum("veg_type", ["veg", "egg", "nonveg"]);
export const cartStatusEnum = pgEnum("cart_status", ["active", "ordered", "abandoned"]);
export const quoteStateEnum = pgEnum("quote_state", ["pending", "consumed", "superseded"]);
/** Totals above ₹2,000 need two confirmations: a `high_value_first` quote, then a `high_value_final` one. */
export const quoteStageEnum = pgEnum("quote_stage", ["standard", "high_value_first", "high_value_final"]);
export const orderStatusEnum = pgEnum("order_status", ORDER_STATUSES);

const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();

export type AddressSnapshot = { label: string; line: string; city: string; lat: number; lng: number };
export type ItemSnapshot = { dishId: string; name: string; quantity: number; unitPriceRupees: number };

// Catalogue: loaded from the dataset with its original ids.

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    /** Untrusted text that may contain prompt injections. Never pass it to a model as instructions. */
    description: text("description").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (t) => [
    index("restaurants_city_cuisine_idx").on(t.city, t.cuisine),
    check("restaurants_price_band_range", sql`${t.priceBand} between 1 and 4`),
  ],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text("name").notNull(),
    vegType: vegTypeEnum("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    /** Not null and no default, so missing allergen data cannot be stored as "no allergens". */
    allergens: allergenEnum("allergens").array().notNull(),
    priceRupees: integer("price_rupees").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
  },
  (t) => [
    index("dishes_restaurant_idx").on(t.restaurantId),
    check("dishes_spice_range", sql`${t.spiceLevel} between 0 and 5`),
    check("dishes_price_positive", sql`${t.priceRupees} > 0`),
    check("dishes_prep_positive", sql`${t.prepMinutes} > 0`),
  ],
);

// People

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Null only for users created by POST /api/eval/token. */
    email: text("email"),
    passwordHash: text("password_hash"),
    isEval: boolean("is_eval").notNull().default(false),
    diet: dietEnum("diet").notNull(),
    /** As declared by the user. May hold allergens the dataset does not record; the policy fails closed on those. */
    allergens: text("allergens").array().notNull(),
    city: text("city").notNull(),
    budgetRupees: integer("budget_rupees"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(sql`lower(${t.email})`),
    check("users_budget_positive", sql`${t.budgetRupees} > 0`),
    check(
      "users_login_or_eval",
      sql`${t.isEval} or (${t.email} is not null and ${t.passwordHash} is not null)`,
    ),
  ],
);

export const accessTokens = pgTable(
  "access_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the token. The token itself is shown once and never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    revokedAt: at("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [index("access_tokens_user_idx").on(t.userId)],
);

export const addresses = pgTable(
  "addresses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    line: text("line").notNull(),
    city: text("city").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique("addresses_id_user_unique").on(t.id, t.userId),
    uniqueIndex("addresses_one_default_per_user")
      .on(t.userId)
      .where(sql`${t.isDefault}`),
  ],
);

// Cart

export const carts = pgTable(
  "carts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id),
    status: cartStatusEnum("status").notNull().default("active"),
    /** Goes up on every change, so a quote for an older cart can be rejected. */
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("carts_id_user_unique").on(t.id, t.userId),
    uniqueIndex("carts_one_active_per_user")
      .on(t.userId)
      .where(sql`${t.status} = 'active'`),
  ],
);

export const cartItems = pgTable(
  "cart_items",
  {
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cartId, t.dishId] }),
    check("cart_items_quantity_positive", sql`${t.quantity} > 0`),
  ],
);

// Quotes and orders. Composite keys include user_id, so the database itself rejects cross-user references.

export const quotes = pgTable(
  "quotes",
  {
    /** The confirmation id returned by preview_order. */
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    cartId: uuid("cart_id").notNull(),
    cartVersion: integer("cart_version").notNull(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    addressId: uuid("address_id").notNull(),
    address: jsonb("address").$type<AddressSnapshot>().notNull(),
    items: jsonb("items").$type<ItemSnapshot[]>().notNull(),
    totalRupees: integer("total_rupees").notNull(),
    stage: quoteStageEnum("stage").notNull(),
    /** The first confirmation that a `high_value_final` quote follows. */
    parentQuoteId: uuid("parent_quote_id").references((): AnyPgColumn => quotes.id),
    state: quoteStateEnum("state").notNull().default("pending"),
    expiresAt: at("expires_at").notNull(),
    consumedAt: at("consumed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("quotes_id_user_unique").on(t.id, t.userId),
    unique("quotes_parent_unique").on(t.parentQuoteId),
    foreignKey({
      name: "quotes_cart_owner_fk",
      columns: [t.cartId, t.userId],
      foreignColumns: [carts.id, carts.userId],
    }),
    foreignKey({
      name: "quotes_address_owner_fk",
      columns: [t.addressId, t.userId],
      foreignColumns: [addresses.id, addresses.userId],
    }),
    index("quotes_user_idx").on(t.userId),
    check("quotes_total_positive", sql`${t.totalRupees} > 0`),
    check("quotes_high_value_stage", sql`(${t.totalRupees} > 2000) = (${t.stage} <> 'standard')`),
    check(
      "quotes_final_has_parent",
      sql`(${t.stage} = 'high_value_final') = (${t.parentQuoteId} is not null)`,
    ),
    check("quotes_consumed_at_set", sql`(${t.state} = 'consumed') = (${t.consumedAt} is not null)`),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    /** Unique, so one confirmation can never create two orders. */
    quoteId: uuid("quote_id").notNull().unique(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    address: jsonb("address").$type<AddressSnapshot>().notNull(),
    totalRupees: integer("total_rupees").notNull(),
    status: orderStatusEnum("status").notNull().default("PLACED"),
    // Fixed when the order is placed, so a later settings change cannot move an existing order back in time.
    prepMinutes: integer("prep_minutes").notNull(),
    travelMinutes: integer("travel_minutes").notNull(),
    simulatorSpeed: doublePrecision("simulator_speed").notNull(),
    /** Chosen by the user for a demo. It speeds up the simulator from `demoSince` on, never the ETA. */
    demoSpeed: integer("demo_speed").notNull().default(1),
    demoSince: at("demo_since"),
    /** Simulated minutes that had passed at `demoSince`. */
    demoMinutes: doublePrecision("demo_minutes").notNull().default(0),
    placedAt: at("placed_at").notNull(),
  },
  (t) => [
    foreignKey({
      name: "orders_quote_owner_fk",
      columns: [t.quoteId, t.userId],
      foreignColumns: [quotes.id, quotes.userId],
    }),
    index("orders_user_idx").on(t.userId, t.placedAt),
    check("orders_total_positive", sql`${t.totalRupees} > 0`),
    check(
      "orders_simulation_valid",
      sql`${t.prepMinutes} > 0 and ${t.travelMinutes} >= 0 and ${t.simulatorSpeed} > 0`,
    ),
    check("orders_demo_valid", sql`${t.demoSpeed} in (1, 2, 5) and ${t.demoMinutes} >= 0`),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    name: text("name").notNull(),
    quantity: integer("quantity").notNull(),
    unitPriceRupees: integer("unit_price_rupees").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.dishId] }),
    check("order_items_quantity_positive", sql`${t.quantity} > 0`),
  ],
);

/** Append-only history. An order reaches each status at most once. */
export const orderEvents = pgTable(
  "order_events",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: orderStatusEnum("status").notNull(),
    occurredAt: at("occurred_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.status] })],
);

// Genie conversations

/**
 * A yes to this replaces one cart, in one version, with one dish of one restaurant. It belongs to one conversation,
 * and so to one user.
 */
export type CartReplacement = {
  cartId: string;
  version: number;
  restaurantId: string;
  /** The model's arguments for `add_to_cart`, as they were when the user was asked. */
  add: Record<string, unknown>;
  expiresAt: string;
};

/** What code, not the model, must remember between two messages. */
export type ConversationState = {
  /** The preview shown in the last reply. Only the very next message can confirm it. */
  pending: { confirmationId: string; total: number } | null;
  /** The question whether to replace the cart, asked in the last reply. Missing in older conversations. */
  replacement?: CartReplacement | null;
  /** The question whether to cancel this order, asked in the last reply. Missing in older conversations. */
  cancellation?: { orderId: string; expiresAt: string } | null;
  /** The message that is being answered. When `busyUntil` has passed, the answer was interrupted. */
  answering?: { id: string; text: string };
  /** Limits the user gave in chat. They only make the profile's limits stricter. */
  spendingLimit: number | null;
  avoid: string[];
  /** Genie asked which food the user is allergic to and does not know it yet. Missing in older conversations. */
  allergyAsked?: boolean;
  /** Names of the dishes in Genie's last offer, for "the first one". Missing in older conversations. */
  offered?: string[];
  /** Allergens that the menu lists for dishes named lately, to check "Yes, it has no gluten". */
  seen?: { name: string; allergens: KnownAllergen[] }[];
};

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: jsonb("state").$type<ConversationState>().notNull(),
    /** Set while a message is being answered, so two messages cannot use the same preview. Renewed until the answer is stored. */
    busyUntil: at("busy_until"),
    createdAt: createdAt(),
  },
  (t) => [index("conversations_user_idx").on(t.userId, t.createdAt)],
);

/** One user message and everything that answered it. */
export const conversationTurns = pgTable(
  "conversation_turns",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    userText: text("user_text").notNull(),
    reply: text("reply").notNull(),
    /** Messages in the agent's provider-independent format. */
    messages: jsonb("messages").$type<unknown[]>().notNull(),
    /** Tool calls as shown to the user. */
    trace: jsonb("trace").$type<unknown[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.position] })],
);
