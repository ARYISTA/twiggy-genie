import type { Cart, Dish, MenuResult, Order, SearchResult } from "@twiggy/contracts";

const dish = (d: Dish) => ({
  id: d.id,
  name: d.name,
  price: d.price,
  type: d.veg_type,
  jain: d.jain_friendly,
  spice: d.spice_level,
  allergens: d.allergens,
  rating: d.rating,
  eta_minutes: d.eta?.minutes ?? null,
});

/**
 * The part of a tool result that the model needs. Fewer tokens fit a free quota, and the user's street address and
 * coordinates stay out of requests to the model's provider.
 */
export function compact(tool: string, result: Record<string, unknown>): unknown {
  switch (tool) {
    case "search_restaurants": {
      const r = result as unknown as SearchResult;
      return {
        ...(r.notice && { notice: r.notice }),
        total: r.total,
        restaurants: r.restaurants.map((x) => ({
          id: x.id,
          name: x.name,
          cuisine: x.cuisine,
          rating: x.rating,
          ...(!x.delivers_to_you && { delivers_to_you: false }),
          // Without an id, a dish from another city can be talked about but not added.
          dishes: x.dishes.map((d) => (x.delivers_to_you ? dish(d) : { ...dish(d), id: undefined })),
        })),
        blocked: { count: r.blocked.count, reasons: r.blocked.reasons },
        ...(r.no_match && {
          no_match: r.no_match.message,
          alternatives: r.no_match.alternatives.map((d) => ({ ...dish(d), restaurant: d.restaurant.name })),
        }),
      };
    }
    case "get_menu": {
      const r = result as unknown as MenuResult;
      const { id, name, cuisine, accepts_orders, delivers_to_you } = r.restaurant;
      return {
        ...(r.notice && { notice: r.notice }),
        restaurant: { id, name, cuisine, accepts_orders, delivers_to_you },
        dishes: r.dishes.filter((d) => d.can_order).map(dish),
        cannot_order: r.dishes
          .filter((d) => !d.can_order)
          .map((d) => ({ name: d.name, why: d.problems.map((p) => p.message) })),
      };
    }
    case "add_to_cart":
    case "view_cart": {
      // A removal that waits is a note from the agent, not a cart.
      if (!("items" in result)) return result;
      const r = result as unknown as Cart;
      return {
        restaurant: r.restaurant,
        items: r.items.map(({ dish_id, name, quantity, unit_price }) => ({
          dish_id,
          name,
          quantity,
          unit_price,
        })),
        total: r.total,
        budget: r.budget,
        eta_minutes: r.eta?.minutes ?? null,
        problems: r.problems.map((p) => p.message),
      };
    }
    case "track_order":
    case "cancel_order": {
      const r = result as unknown as Order;
      return {
        order_id: r.order_id,
        status: r.status,
        restaurant: r.restaurant.name,
        items: r.items.map(({ name, quantity }) => ({ name, quantity })),
        total: r.total,
        // The model repeats this as it is, and the user reads Indian time.
        estimated_delivery_at: `${new Date(r.estimated_delivery_at).toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
          dateStyle: "medium",
          timeStyle: "short",
        })} IST`,
        can_cancel: r.can_cancel,
      };
    }
    default:
      return result;
  }
}

/** Removes confirmation ids, which neither the model nor the tool trace needs. */
export function withoutConfirmationIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutConfirmationIds);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "confirmation_id")
      .map(([key, v]) => [key, withoutConfirmationIds(v)]),
  );
}
