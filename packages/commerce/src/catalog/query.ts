import type { SearchInput, SearchResult } from "@twiggy/contracts";
import { ALLERGEN_WORDS } from "../policy/policy.ts";

export type Filters = Omit<NonNullable<SearchResult["understood"]>, "dish" | "cuisine">;

const SPICY = 4;
const MILD = 2;

/** Words that describe a wish, not a name. A test checks that no name in the dataset contains one of them. */
export const NOT_A_NAME = new Set(
  (
    "food foods dish dishes meal meals lunch dinner breakfast snack snacks restaurant restaurants something anything some " +
    "any a an the for of and or with in from at please light heavy filling tasty delicious yummy good nice best great " +
    "cheap quick fast fresh hot plain simple crispy popular famous"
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
  const onlyVeg = names.length === 1 && names[0]!.toLowerCase() === "veg";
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
