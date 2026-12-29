import { minutesLimit, namesCity, wantsJain, wantsSpicy } from "../language.ts";
import { SPICY } from "../lookups.ts";
import type { TurnContext } from "./context.ts";
import { type Args, CODE_ONLY, lower, without } from "./helpers.ts";

const SEARCH_LIMIT = 5;

/** The user's limits, applied to every call whatever the model asked for. */
export function limited({ text, state }: TurnContext, tool: string, given: object): Args {
  const args = without({ ...given }, tool === "add_to_cart" ? CODE_ONLY : []);
  if (["search_restaurants", "add_to_cart", "preview_order"].includes(tool) && state.avoid.length) {
    const own = Array.isArray(args.exclude_allergens) ? (args.exclude_allergens as unknown[]) : [];
    args.exclude_allergens = [...new Set([...own, ...state.avoid])];
  }
  if (tool === "search_restaurants") {
    args.limit = lower(args.limit, SEARCH_LIMIT);
    // Food from another city cannot be ordered, so a search leaves the delivery city only when the user says so.
    if (!namesCity(text, args.city)) delete args.city;
    if (state.spendingLimit !== null) args.max_price = lower(args.max_price, state.spendingLimit);
    const minutes = minutesLimit(text);
    if (minutes !== null) args.max_eta_minutes = lower(args.max_eta_minutes, minutes);
    if (wantsJain(text)) args.jain_only = true;
    if (wantsSpicy(text)) {
      args.min_spice = Math.max(typeof args.min_spice === "number" ? args.min_spice : 0, SPICY);
    }
  }
  if (tool === "preview_order" && state.spendingLimit !== null) {
    args.max_total = lower(args.max_total, state.spendingLimit);
  }
  return args;
}
