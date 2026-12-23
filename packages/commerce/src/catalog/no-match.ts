import { type Dish, NO_MATCH_REASONS, type SearchInput } from "@twiggy/contracts";
import type { DishRow, RestaurantRow } from "./catalog.ts";

type NoMatch = { reason: (typeof NO_MATCH_REASONS)[number]; message: string };
/** One dish that has the right name and cuisine, before any other filter. `eta` is null in another city. */
export type Candidate = {
  d: DishRow;
  r: RestaurantRow;
  open: boolean;
  eta: Dish["eta"];
  problems: { message: string }[];
};

const list = (values: Iterable<string>) => [...new Set(values)].slice(0, 5).join(", ");

/**
 * Says why a search found nothing. Without this, a caller cannot tell a wrong word from a dish that does not exist, and
 * a model keeps guessing. It only reads: diet, allergies and filters stay as they were.
 */
export function explainNoMatch(
  input: Omit<SearchInput, "city">,
  city: string,
  candidates: readonly Candidate[],
): NoMatch {
  const asked = [input.query, input.cuisine].filter(Boolean).join(" ");
  const what = asked ? `"${asked}"` : "A dish";
  if (!candidates.length) {
    return {
      reason: "UNKNOWN_NAME",
      message: `No dish, restaurant or cuisine on Twiggy matches "${asked}".`,
    };
  }
  const here = candidates.filter((c) => c.r.city === city);
  if (!here.length) {
    const cities = list(candidates.map((c) => c.r.city));
    return {
      reason: "NOT_IN_CITY",
      message: `${what} is not available in ${city}, only in ${cities}. Restaurants deliver within their own city.`,
    };
  }
  const open = here.filter((c) => c.open);
  if (!open.length) {
    return {
      reason: "CLOSED",
      message: `${what} is only offered by restaurants that are not taking orders now: ${list(here.map((c) => `${c.r.name} (open ${c.r.openHours})`))}.`,
    };
  }
  const allowed = open.filter((c) => !c.problems.length);
  if (!allowed.length) {
    return {
      reason: "BLOCKED",
      message:
        `Every match in ${city} is blocked by the user's diet or allergies: ${list(open.flatMap((c) => c.problems.map((p) => p.message))).replace(/\.$/, "")}`.replace(
          /\.?$/,
          ".",
        ),
    };
  }

  // Something suitable exists, so one or more filters are too strict. Each is reported with the nearest value.
  const { max_price, max_eta_minutes, min_spice, max_spice, min_rating } = input;
  const tests: Record<string, (c: Candidate) => boolean> = {
    price: (c) => max_price === undefined || c.d.priceRupees <= max_price,
    time: (c) => max_eta_minutes === undefined || (c.eta !== null && c.eta.minutes <= max_eta_minutes),
    spice: (c) =>
      (min_spice === undefined || c.d.spiceLevel >= min_spice) &&
      (max_spice === undefined || c.d.spiceLevel <= max_spice),
    rating: (c) => min_rating === undefined || c.r.rating >= min_rating,
  };
  const nearest: Record<string, (c: Candidate[]) => string> = {
    price: (c) => `the cheapest costs ₹${Math.min(...c.map((x) => x.d.priceRupees))}`,
    time: (c) => `the fastest takes ${Math.min(...c.map((x) => x.eta?.minutes ?? Infinity))} minutes`,
    spice: (c) => `the spice levels are ${list(c.map((x) => String(x.d.spiceLevel)).sort())}`,
    rating: (c) => `the best restaurant is rated ${Math.max(...c.map((x) => x.r.rating))}`,
  };
  const hints = Object.keys(tests).flatMap((name) => {
    const rest = allowed.filter((c) => Object.entries(tests).every(([n, ok]) => n === name || ok(c)));
    return rest.length && !rest.some(tests[name]!) ? [nearest[name]!(rest)] : [];
  });
  return {
    reason: "FILTERS",
    message: hints.length
      ? `${what} exists in ${city}, but not within these limits: ${hints.join("; ")}.`
      : `${what} exists in ${city}, but nothing meets all of these limits together.`,
  };
}
