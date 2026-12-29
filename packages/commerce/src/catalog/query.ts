import type { SearchInput, SearchResult } from "@twiggy/contracts";
import { ALLERGEN_WORDS } from "../policy/policy.ts";

export type Filters = Omit<NonNullable<SearchResult["understood"]>, "dish" | "cuisine" | "restaurant">;

const SPICY = 4;
const MILD = 2;

/** Words that describe a wish, not a name. A test checks that no name in the dataset contains one of them. */
export const NOT_A_NAME = new Set(
  (
    "food foods dish dishes meal meals lunch dinner breakfast snack snacks restaurant restaurants something anything some " +
    "any a an the for of and or with in from at please light heavy filling tasty delicious yummy good nice best great " +
    "cheap quick fast fresh hot plain simple crispy popular famous kuch khana"
  ).split(" "),
);

const FOOD = `(?:${ALLERGEN_WORDS.map((w) => `${w.replace("_", "[ _-]?")}s?`).join("|")})`;
const FOODS = String.raw`${FOOD}(?:\s*(?:,|&|/|\band\b|\bor\b)\s*${FOOD})*`;
/** Each pattern captures foods to avoid. The last one also takes foods that restaurants do not report. */
const AVOID = [
  new RegExp(String.raw`\b(${FOODS})[ -]?(?:free|less|allergy|allergic)\b`, "gi"),
  new RegExp(String.raw`\b(?:no|non|without|avoid|allergic to|allergy to)[ -]+(${FOODS})\b`, "gi"),
  /\b(\p{L}+)[ -]free\b/giu,
];

/**
 * Takes diets, allergens and spice out of a text and returns them as filters, with the words that are left. As part of a
 * name such words would match no dish. The filters only add to the user's profile, which always applies as well.
 */
export function readConstraints(text: string): { rest: string; filters: Filters } {
  const filters: Filters = {};
  const avoid = new Set<string>();
  let rest = text;
  const take = (pattern: RegExp, then: (match: string) => void = () => {}) => {
    rest = rest.replace(pattern, (match: string, food: unknown) => {
      if (typeof food === "string" && NOT_A_NAME.has(food.toLowerCase())) return match;
      then(typeof food === "string" ? food : match);
      return " ";
    });
  };
  for (const pattern of AVOID) {
    take(pattern, (foods) => {
      for (const food of foods.toLowerCase().split(/\s*(?:,|&|\/|\band\b|\bor\b)\s*/)) avoid.add(food);
    });
  }
  // The absence of a restriction is no filter. It must be read first, or "non veg" would mean "veg".
  take(/\bnon?t?[ -]*(?:jain|veg(?:etarian)?)\b/gi);
  take(/\bjain(?:[ -](?:friendly|style))?\b/gi, () => (filters.jain_only = true));
  take(/\bvegan\b/gi, () => {
    filters.veg_only = true;
    avoid.add("dairy").add("egg");
  });
  take(/\bpure[ -]?veg\b|\bveg[ -]only\b|\bonly[ -]veg\b|\b(?:pure |only )?vegetarian(?: only)?\b/gi, () => {
    filters.veg_only = true;
  });
  take(/\b(?:not|non|no|less)[ -]+(?:too |very |so )?(?:spicy|spice)\b|\bmild\b/gi, () => {
    filters.max_spice = MILD;
  });
  take(/\bspicy\b/gi, () => (filters.min_spice = SPICY));
  if (avoid.size) filters.exclude_allergens = [...avoid];
  return { rest: rest.replace(/\s+/g, " ").trim(), filters };
}

const nameWords = (text: string) =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !NOT_A_NAME.has(w.toLowerCase()));

const lowerWords = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const isNumber = (word: string | undefined) => word !== undefined && /^\d+$/.test(word);

/**
 * Separates a restaurant's name from the dish in a search such as "dosa Chaat Hub 1". Only a full name counts, with or
 * without its number. One shared word is not enough: "biryani" is a dish, also where a "Biryani Express" exists.
 */
export function splitRestaurant(
  query: string,
  restaurantNames: Iterable<string>,
): { dish: string; restaurant: string } {
  const said = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  const lower = said.map((w) => w.toLowerCase());
  let best = { start: 0, length: 0 };
  for (const name of restaurantNames) {
    const full = lowerWords(name);
    const base = isNumber(full.at(-1)) ? full.slice(0, -1) : full;
    for (const tried of [full, ...(base.length > 1 ? [base] : [])]) {
      const start = lower.findIndex((_, i) => tried.every((w, j) => lower[i + j] === w));
      if (start < 0 || tried.length <= best.length) continue;
      // "Spice House 7" does not exist, so it must not become "any Spice House".
      if (tried === base && base !== full && isNumber(lower[start + tried.length])) continue;
      best = { start, length: tried.length };
    }
  }
  const end = best.start + best.length;
  return {
    restaurant: said.slice(best.start, end).join(" "),
    dish: [...said.slice(0, best.start), ...said.slice(end)].join(" "),
  };
}

const VEG = /^(?:veg|veggie)$/i;
/**
 * "Veg" is part of some names, such as "Veg Dum Biryani". When no dish has all of these words in its own name, it is the
 * wish for a vegetarian dish: "veg dosa". Returns the words without it then, or null when "veg" belongs to the name.
 */
export function withoutVeg(dish: string, isDishName: (dish: string) => boolean): string | null {
  const said = dish.split(" ");
  const left = said.filter((w) => !VEG.test(w));
  if (left.length === said.length || (left.length && isDishName(dish))) return null;
  return left.join(" ");
}

const highest = (...values: (number | undefined)[]) => {
  const given = values.filter((v) => v !== undefined);
  return given.length ? Math.max(...given) : undefined;
};
const lowest = (...values: (number | undefined)[]) => {
  const given = values.filter((v) => v !== undefined);
  return given.length ? Math.min(...given) : undefined;
};

/** Splits the free text of a search into a name to look for and filters. A given filter can only become stricter. */
export function readQuery<T extends Omit<SearchInput, "limit">>(
  input: T,
): { input: T; understood: SearchResult["understood"] } {
  if (!input.query && !input.cuisine) return { input, understood: undefined };
  const query = readConstraints(input.query ?? "");
  // "Jain" is sometimes sent as a cuisine. A real cuisine, such as "Street Food", holds no such word and stays whole.
  const cuisine = readConstraints(input.cuisine ?? "");
  const cuisineLeft = Object.keys(cuisine.filters).length ? nameWords(cuisine.rest).join(" ") : input.cuisine;

  let names = nameWords(query.rest);
  const onlyVeg = names.length === 1 && VEG.test(names[0]!);
  if (onlyVeg) names = [];
  const allergens = [
    ...new Set([...(query.filters.exclude_allergens ?? []), ...(cuisine.filters.exclude_allergens ?? [])]),
  ];
  const found: Filters = {
    ...cuisine.filters,
    ...query.filters,
    ...(onlyVeg && { veg_only: true }),
    ...(allergens.length && { exclude_allergens: allergens }),
  };
  const min_spice = highest(input.min_spice, found.min_spice);
  const max_spice = lowest(input.max_spice, found.max_spice);
  return {
    input: {
      ...input,
      query: names.join(" ") || undefined,
      cuisine: cuisineLeft || undefined,
      ...(found.veg_only && { veg_only: true }),
      ...(found.jain_only && { jain_only: true }),
      ...(min_spice !== undefined && { min_spice }),
      ...(max_spice !== undefined && { max_spice }),
      ...(allergens.length && {
        exclude_allergens: [...new Set([...(input.exclude_allergens ?? []), ...allergens])],
      }),
    },
    understood: { dish: names.join(" ") || null, ...(cuisineLeft && { cuisine: cuisineLeft }), ...found },
  };
}
