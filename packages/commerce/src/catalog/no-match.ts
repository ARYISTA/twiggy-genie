import type { Dish, SearchInput, SearchResult } from "@twiggy/contracts";
import type { DishRow, RestaurantRow } from "./catalog.ts";

type NoMatch = NonNullable<SearchResult["no_match"]>;
/** One dish of the catalogue, before any filter. `eta` is null in another city. */
export type Candidate = {
  /** It has the name that was searched for. */
  rightName: boolean;
  rightCuisine: boolean;
  dish: Dish;
  d: DishRow;
  r: RestaurantRow;
  open: boolean;
  eta: Dish["eta"];
  problems: { message: string }[];
};

type Wanted = Omit<SearchInput, "city"> & { dish: string; restaurant: string };
type Test = (c: Candidate) => boolean;

const list = (values: Iterable<string>) =>
  [...new Set([...values].map((v) => v.replace(/\.$/, "")))].slice(0, 5).join(", ");
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Words shared by dishes that have little in common, such as Masala Dosa and Crab Masala. */
const SAYS_LITTLE = new Set(["veg", "masala", "butter", "special", "regular", "combo"]);
const MAX_ALTERNATIVES = 3;

const limitTests = ({
  max_price,
  max_eta_minutes,
  min_spice,
  max_spice,
  min_rating,
}: Wanted): Record<string, Test> => ({
  price: (c) => max_price === undefined || c.d.priceRupees <= max_price,
  time: (c) => max_eta_minutes === undefined || (c.eta !== null && c.eta.minutes <= max_eta_minutes),
  spice: (c) =>
    (min_spice === undefined || c.d.spiceLevel >= min_spice) &&
    (max_spice === undefined || c.d.spiceLevel <= max_spice),
  rating: (c) => min_rating === undefined || c.r.rating >= min_rating,
});

/**
 * Dishes that share the most words with the wanted one: other chicken dishes for "chicken biryani". Each can be
 * ordered now, in the delivery city and within every limit. Without a shared word there is no alternative.
 */
function alternativesTo(input: Wanted, deliveryCity: string, all: readonly Candidate[]) {
  const asked = wordsOf(input.dish).filter((w) => !SAYS_LITTLE.has(w) && !/^\d+$/.test(w));
  const tests = Object.values(limitTests(input));
  const scored = all
    .filter((c) => c.r.city === deliveryCity && c.open && !c.problems.length && tests.every((ok) => ok(c)))
    .map((c) => {
      const name = wordsOf(c.d.name).map((w) => w.replace(/s$/, ""));
      return { c, score: asked.filter((w) => name.includes(w.replace(/s$/, ""))).length };
    });
  const best = Math.max(0, ...scored.map((s) => s.score));
  if (!best) return [];
  const byName = new Map<string, Candidate>();
  for (const { c } of scored
    .filter((s) => s.score === best)
    .sort((a, b) => b.c.d.rating - a.c.d.rating || a.c.d.id.localeCompare(b.c.d.id))) {
    const name = c.d.name.replace(/\s*\(.*/, "");
    if (!byName.has(name)) byName.set(name, c);
  }
  return [...byName.values()].slice(0, MAX_ALTERNATIVES).map(({ dish, r }) => ({
    ...dish,
    restaurant: { id: r.id, name: r.name, cuisine: r.cuisine },
  }));
}

/**
 * Says why a search found nothing. Without this, a caller cannot tell a wrong word from a dish that does not exist, and
 * a model keeps guessing. It only reads: diet, allergies and filters stay as they were.
 */
export function explainNoMatch(
  input: Wanted,
  { search: city, delivery }: { search: string; delivery: string },
  all: readonly Candidate[],
): NoMatch {
  const reason = findReason(input, city, all);
  return {
    ...reason,
    alternatives: reason.reason === "FILTERS" ? [] : alternativesTo(input, delivery, all),
  };
}

function findReason(input: Wanted, city: string, all: readonly Candidate[]): Omit<NoMatch, "alternatives"> {
  const candidates = all.filter((c) => c.rightName && c.rightCuisine);
  if (!candidates.length && input.query && input.cuisine) {
    // The dish may exist under another cuisine. "Unknown" would then be false, and could hide a blocked dish.
    const others = all.filter((c) => c.rightName);
    if (others.length) {
      const found = findReason(
        { ...input, cuisine: undefined },
        city,
        others.map((c) => ({ ...c, rightCuisine: true })),
      );
      return found.reason === "FILTERS"
        ? {
            ...found,
            message: `"${input.query}" is not ${input.cuisine} but ${list(others.map((c) => c.r.cuisine))}. Search for it without the cuisine.`,
          }
        : found;
    }
  }
  const cuisine = input.cuisine?.toLowerCase() === input.query?.toLowerCase() ? undefined : input.cuisine;
  const asked = [input.query, cuisine].filter(Boolean).join(" ");
  const what = asked ? `"${asked}"` : "A dish";
  if (!candidates.length) {
    // One word of a restaurant's name does not find it, so its full name is suggested.
    const said = wordsOf(asked);
    const similar = all.filter((c) => c.r.city === city && said.every((w) => wordsOf(c.r.name).includes(w)));
    return {
      reason: "UNKNOWN_NAME",
      message:
        `No dish, restaurant or cuisine on Twiggy matches "${asked}".` +
        (said.length && similar.length
          ? ` To see a restaurant's dishes, search for its full name: ${list(similar.map((c) => c.r.name))}.`
          : ""),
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
      message: `Every match in ${city} is blocked by the user's diet or allergies: ${list(open.flatMap((c) => c.problems.map((p) => p.message)))}.`,
    };
  }

  // Something suitable exists, so one or more filters are too strict. Each is reported with the nearest value.
  const tests = limitTests(input);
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
