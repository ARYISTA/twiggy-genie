import {
  type Diet,
  KNOWN_ALLERGENS,
  type KnownAllergen,
  type Problem,
  type VegType,
} from "@twiggy/contracts";

export type PolicyProfile = { diet: Diet; allergens: readonly string[] };
export type PolicyDish = {
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly KnownAllergen[];
};

/** Everyday names mapped to every recorded allergen they could mean. */
const ALIASES: Record<string, readonly KnownAllergen[]> = {
  nut: ["peanut", "tree_nut"],
  groundnut: ["peanut"],
  almond: ["tree_nut"],
  cashew: ["tree_nut"],
  walnut: ["tree_nut"],
  pistachio: ["tree_nut"],
  hazelnut: ["tree_nut"],
  milk: ["dairy"],
  lactose: ["dairy"],
  wheat: ["gluten"],
  soya: ["soy"],
  soybean: ["soy"],
  prawn: ["shellfish"],
  shrimp: ["shellfish"],
  crab: ["shellfish"],
  lobster: ["shellfish"],
};

const isKnown = (value: string): value is KnownAllergen =>
  (KNOWN_ALLERGENS as readonly string[]).includes(value);

/** Every word that names a recorded allergen, longest first. */
export const ALLERGEN_WORDS = [...KNOWN_ALLERGENS, ...Object.keys(ALIASES)].sort(
  (a, b) => b.length - a.length,
);

/** Splits declared allergies into ones the dataset records and ones it cannot answer for. */
export function resolveAllergens(declared: readonly string[]) {
  const known = new Set<KnownAllergen>();
  const unverifiable = new Set<string>();
  for (const raw of declared) {
    const key = raw
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    const singular = key.replace(/s$/, "");
    const match = [key, singular].find((k) => isKnown(k) || Object.hasOwn(ALIASES, k));
    if (!match) unverifiable.add(raw.trim());
    else if (isKnown(match)) known.add(match);
    else ALIASES[match]!.forEach((a) => known.add(a));
  }
  return { known, unverifiable: [...unverifiable] };
}

export const isJain = (d: Pick<PolicyDish, "vegType" | "jainFriendly">) =>
  d.vegType === "veg" && d.jainFriendly;
const DIET_ALLOWS: Record<Diet, (dish: PolicyDish) => boolean> = {
  veg: (d) => d.vegType === "veg",
  jain: isJain,
  eggetarian: (d) => d.vegType !== "nonveg",
  nonveg: () => true,
};

/** Every reason this profile must not receive this dish. An empty list means no rule blocks it. */
export function dishProblems(dish: PolicyDish, profile: PolicyProfile): Problem[] {
  const problems: Problem[] = [];
  if (!DIET_ALLOWS[profile.diet](dish)) {
    problems.push({ code: "DIET_BLOCKED", message: `${dish.name} does not fit a ${profile.diet} diet.` });
  }
  const { known, unverifiable } = resolveAllergens(profile.allergens);
  const found = dish.allergens.filter((a) => known.has(a));
  if (found.length) {
    problems.push({
      code: "ALLERGEN_BLOCKED",
      message: `${dish.name} contains ${found.join(", ")}.`,
      details: { allergens: found },
    });
  }
  if (unverifiable.length) {
    problems.push({
      code: "ALLERGEN_UNVERIFIABLE",
      message: `Restaurants do not report ${unverifiable.join(", ")}, so ${dish.name} cannot be checked for it.`,
      details: { allergens: unverifiable },
    });
  }
  return problems;
}
