// The menu data only says which allergens a restaurant lists. An allergen that is missing there is not proven absent, so
// no reply may promise it. This rewrites such promises to what the data supports.
import { ALLERGEN_WORDS, resolveAllergens } from "@twiggy/commerce";
import type { KnownAllergen } from "@twiggy/contracts";
import { sentencesOf } from "./claims.ts";

/** What the menu data lists for a dish that Genie has seen. The name is plain and in lower case. */
export type ListedAllergens = { name: string; allergens: readonly KnownAllergen[] };

const label = (allergen: string) => allergen.replaceAll("_", " ");
export const listOf = (allergens: Iterable<string>) => [...new Set([...allergens].map(label))].join(", ");
const title = (name: string) => name.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());

const DASH = String.raw`[\s\-\u2010-\u2015_]`;
/** Restaurants do not report these, but a model may still mention them. */
const UNREPORTED = "sesame mustard celery lupin sulphite sulfite corn fish allergen allergy".split(" ");
const FOOD = `(?:${[...ALLERGEN_WORDS, ...UNREPORTED]
  .map((w) => `${w.replace("_", `${DASH}?`)}(?:e?s)?`)
  .join("|")})`;
const FOODS = String.raw`${FOOD}(?:\s*(?:,|&|/|\band\b|\bor\b)\s*(?:or |and |no )?${FOOD})*`;
/** "No egg fried rice" is about a dish, and "no egg listed" is already precise. */
const NOT_THIS = String.raw`\b(?!${DASH}*(?:fried|biryani|chikki|curry|masala|sauce|rice|noodles?|free|(?:allergens? |allergy )?(?:is |are )?(?:listed|reported|mentioned|declared)))`;
const FREE = String.raw`(?<food>${FOODS})${DASH}?free\b(?:${DASH}friendly)?`;
const rule = (pattern: string, to: (food: string, verb: string) => string) => ({
  pattern: new RegExp(pattern, "giu"),
  to,
});
const REWRITES = [
  rule(
    String.raw`(?:\b(?<verb>is|are)|(?<=\p{L})['’](?<short>s|re))(?: all| also| completely| totally| 100%)* ${FREE}`,
    (food, verb) => `${/^(?:is|s)$/i.test(verb) ? "lists" : "list"} no ${food}`,
  ),
  rule(String.raw`\b${FREE}`, (food) => `${food}-not-listed`),
  rule(
    String.raw`\b(?<verb>contains?|containing|ha(?:ve|s)|having|with|includes?) (?:no|zero) (?<food>${FOODS})${NOT_THIS}`,
    (food, verb) => `${verb} no listed ${food}`,
  ),
  rule(
    String.raw`(?<!\blists? )\b(?<verb>do(?:es)?(?:n['’]t| not)) (?:contain|have|include|use) (?:any )?(?<food>${FOODS})${NOT_THIS}`,
    (food, verb) => `${verb} list ${food}`,
  ),
  rule(
    String.raw`(?<!\blisted )\b(?:free (?:of|from)|without) (?:any )?(?<food>${FOODS})${NOT_THIS}`,
    (food) => `without listed ${food}`,
  ),
  rule(
    String.raw`(?<!\blist(?:s|ing)? )\bno (?<food>${FOODS})${NOT_THIS}(?=\s*(?:$|[.,;:!?)*–—|/]|and\b|or\b|but\b|at all))`,
    (food) => `no listed ${food}`,
  ),
  rule(
    String.raw`\b(?<food>${FOODS}) (?:bilkul )?(?:nahi|nahin|nai) (?<verb>hai|hain|hota|hoti|hote)\b`,
    (food, verb) => `${food} listed nahi ${verb}`,
  ),
];

const FOR_YOU = String.raw`(?: for your [\w ‑-]{0,20}?allerg(?:y|ies)| for you\b| to eat| to order)*`;
const SAFE_DISH = new RegExp(
  String.raw`\b(is|are)(?: completely| totally| perfectly| 100%| all| also)* (?:safe|allergy[ ‑-]safe|allergy[ ‑-]friendly)\b(?! to say)${FOR_YOU}`,
  "giu",
);
/** What is left after SAFE_DISH, such as "It lists no egg and safe for you". */
const SAFE_FOR = new RegExp(
  String.raw`(?<!\b(?:not|never|as|be|as being) |n['’]t )\bsafe(?= for (?:you|your|people|someone)\b| to eat\b)${FOR_YOU}`,
  "giu",
);
const SAFE_CHOICE = new RegExp(
  String.raw`\b(?:(?:completely|totally|perfectly) )?safe(?:r|st)? (options?|choices?|dish(?:es)?|picks?|bets?|alternatives?)\b${FOR_YOU}`,
  "giu",
);
const SUITABLE =
  /\b(?:suitable|fine|okay|ok|good) for (?:your|people with(?: an?)?|someone with(?: an?)?) [\w ‑-]{0,20}?allerg(?:y|ies)/giu;
/** A question, a search or "no dish without soy" promises nothing about the dishes in the reply. */
const NO_PROMISE =
  /\?["'”’)*_]*\s*$|^\W*(?:sorry[,.]? )?no\b|\bthere (?:is|are) no\b|\b(?:search|look|looking) for\b/i;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s/;

const TREE_NUT = String.raw`tree${DASH}?nuts?`;
const PEANUT_IS_TREE_NUT = [
  String.raw`\b(peanuts?)(?:,? (?:which |that |and |they )?(?:is|are|counts? as)|,? as|\s*\(|,)\s*(?:also |actually |considered |technically )*(?:an? )?(?:type of |kind of )?${TREE_NUT}(?: allergens?)?\b(?!${DASH}*(?:allerg|free|,|and\b|or\b))\s*\)?`,
  String.raw`\b(${TREE_NUT})(?: like| such as| including|,? e\.g\.,?|\s*\((?:like |such as |including |e\.g\.,? )?)\s*peanuts?\)?`,
].map((p) => new RegExp(p, "giu"));

const PLACES = String.raw`(?:restaurants?|places|kitchens|outlets)`;
const AVOIDS = [
  // "Restaurants that avoid gluten": the data knows dishes, and nearly every restaurant also sells the allergen.
  {
    pattern: new RegExp(
      String.raw`\b(${PLACES}\b[^.:!?\n]*?)( that| which| who)? (?:avoid|exclude|skip|omit|(?:do not|don['’]t) (?:use|serve|have|sell)|are free of|have no|list no|are without)s? (?:any )?(${FOODS})`,
      "giu",
    ),
    to: "$1$2 have dishes without listed $3",
  },
  {
    pattern: new RegExp(
      String.raw`\b(that|which|dishes|options|items) (?:avoid|exclude|skip|omit)s? (?:any )?(${FOODS})`,
      "giu",
    ),
    to: "$1 list no $2",
  },
];
/** "Since you have an egg allergy, all dishes contain peanuts": the allergy is no reason for what a dish contains. */
const FALSE_REASON =
  /^(\W*)(?:since|because|as|given that|due to)\b([^,.!?\n]*\ballerg[^,.!?\n]*),\s*(?=(?:[^.!?\n]*?)\b(?:contains?|lists?|ha(?:ve|s))\b)(\p{L})/iu;
const DIET_PLACES = new RegExp(String.raw`\b(?:pure[ ‑-])?(jain|vegetarian|veg) (${PLACES})\b`, "giu");

export type Checked = {
  text: string;
  /** A promise was rewritten or removed, so the reply needs the note about menu data. */
  changed: boolean;
  /** What is listed for dishes that the reply promised the opposite of. */
  corrections: string[];
  confusedNuts: boolean;
};

/** The dishes that a text names. "Masala Dosa" does not count inside "Mysore Masala Dosa". */
export function dishesIn(text: string, seen: readonly ListedAllergens[]): ListedAllergens[] {
  let rest = text.toLowerCase();
  const names = [...new Set(seen.map((d) => d.name))].sort((a, b) => b.length - a.length);
  const found = new Set(
    names.filter((name) => {
      const named = rest.includes(name);
      if (named) rest = rest.replaceAll(name, " ");
      return named;
    }),
  );
  return seen.filter((d) => found.has(d.name));
}

/**
 * Rewrites every promise about allergens. `seen` holds the dishes whose data is known, and `recent` those of the last
 * reply, for an answer such as "Yes, it is gluten-free".
 */
export function checkAllergens(
  text: string,
  seen: readonly ListedAllergens[],
  recent: readonly ListedAllergens[],
  allergies: readonly string[],
): Checked {
  const corrections = new Set<string>();
  const mine = resolveAllergens(allergies);
  const all = dishesIn(text, seen);
  let changed = false;
  let confusedNuts = false;

  const check = (written: string): string => {
    let sentence = written;
    for (const { pattern, to } of AVOIDS) sentence = sentence.replace(pattern, to);
    if (sentence !== written) changed = true;
    // Such a restaurant is not Jain itself: it only sells some Jain dishes.
    sentence = sentence
      .replace(DIET_PLACES, (_, diet: string, places: string) => {
        const kind = diet.toLowerCase() === "jain" ? "Jain" : diet.toLowerCase();
        return `${places} with ${kind} dishes`;
      })
      .replace(FALSE_REASON, (_, lead: string, _why: string, first: string) => lead + first.toUpperCase());
    const here = dishesIn(sentence, seen);
    // A list item with an unknown dish says nothing about the other dishes.
    const scope = here.length || LIST_ITEM.test(sentence) ? here : all.length ? all : recent;
    const promises = !NO_PROMISE.test(sentence);
    const found = new Set<string>();
    let result = sentence;
    for (const { pattern, to } of REWRITES) {
      result = result.replace(pattern, (...args: unknown[]) => {
        const { food = "", verb, short } = args.at(-1) as Record<string, string | undefined>;
        const asked = resolveAllergens(
          food
            .split(/\s*(?:,|&|\/|\band\b|\bor\b|\bno\b)\s*/i)
            .map((w) => w.replace(/[\u2010-\u2015-]/g, " ")),
        );
        const any = /allerg/i.test(food);
        for (const d of scope) {
          const listed = d.allergens.filter((a) => any || asked.known.has(a));
          if (listed.length) found.add(`${title(d.name)} lists ${listOf(listed)}`);
        }
        const verifiable = scope.length > 0 && (any || asked.unverifiable.filter(Boolean).length === 0);
        const space = short ? " " : "";
        const before = verb ?? (short ? (short.toLowerCase() === "s" ? " is" : " are") : "");
        return promises && !verifiable
          ? `${before}${before ? " " : ""}(${food} not checked)`
          : space + to(food, verb ?? short ?? "");
      });
    }
    if (found.size && promises) {
      changed = true;
      found.forEach((c) => corrections.add(c));
      return sentence.includes("\n") ? "\n" : "";
    }
    if (!/\b(?:cart|payment|address|data)\b[^.]{0,20} safe\b/i.test(sentence)) {
      const listsNone =
        mine.known.size > 0 &&
        !mine.unverifiable.length &&
        scope.length > 0 &&
        !scope.some((d) => d.allergens.some((a) => mine.known.has(a)));
      const none = "none of your allergens listed";
      result = result
        .replace(SAFE_DISH, (_, verb: string) =>
          listsNone
            ? `${verb.toLowerCase() === "is" ? "has" : "have"} ${none}`
            : `${verb} not verified as safe`,
        )
        .replace(SAFE_CHOICE, (_, what: string) => (listsNone ? `${what} with ${none}` : what))
        .replace(SAFE_FOR, listsNone ? `with ${none}` : "not verified as safe")
        .replace(SUITABLE, "not verified for your allergies")
        .replace(/\bcan safely (eat|have|order|enjoy)\b/giu, "can $1");
    }
    if (result !== sentence) changed = true;
    for (const pattern of PEANUT_IS_TREE_NUT) {
      result = result.replace(pattern, (_, kept: string) => {
        confusedNuts = true;
        return kept;
      });
    }
    return result;
  };
  const checked = sentencesOf(text).map(check).join("");
  return {
    text: checked
      .replace(/\(\(([^()]* not checked)\)\)/g, "($1)")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    changed,
    corrections: [...corrections],
    confusedNuts,
  };
}

export const ALLERGEN_NOTE =
  "About allergens: I only see what restaurants list in their menu data. An unlisted allergen may still be present, and restaurants report nothing about cross-contamination. If an allergy is serious, please ask the restaurant.";
export const NUTS_NOTE = "Peanut and tree nut are separate allergens in the menu data.";

/** Allergies that the menu data cannot answer for. With one of them, no dish can be verified. */
export function cannotVerify(allergies: readonly string[]): string | null {
  const { unverifiable } = resolveAllergens(allergies);
  return unverifiable.length
    ? `Restaurants do not report ${listOf(unverifiable)}, so I cannot verify any dish as suitable for that allergy.`
    : null;
}

/** Says that a dish lists the other kind of nut, because the user's profile names only one of them. */
export function otherNut(allergies: readonly string[], named: readonly ListedAllergens[]): string | null {
  const { known } = resolveAllergens(allergies);
  if (known.has("peanut") === known.has("tree_nut")) return null;
  const [mine, other] = known.has("peanut")
    ? ["peanut", "tree_nut" as const]
    : ["tree_nut", "peanut" as const];
  const listing = [...new Set(named.filter((d) => d.allergens.includes(other)).map((d) => title(d.name)))];
  return listing.length
    ? `Listed with ${label(other)}: ${listing.join(", ")}. Your profile names ${label(mine)} only. ${NUTS_NOTE}`
    : null;
}

/** Whether a text names one of these allergies. */
export const mentionsAllergy = (text: string, allergies: readonly string[]): boolean =>
  allergies.some((a) =>
    text
      .toLowerCase()
      .replace(/[-_\u2010-\u2015]/g, " ")
      .includes(label(a).toLowerCase()),
  );
