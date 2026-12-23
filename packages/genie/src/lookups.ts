import type { MenuResult, SearchResult } from "@twiggy/contracts";
import { containsWords, minutesLimit, wantsJain, wantsSpicy, wordsOf } from "./language.ts";

/** What this message's lookups said about a dish. */
export type DishFacts = {
  id: string;
  name: string;
  price: number;
  spice: number;
  jain: boolean;
  minutes: number | null;
  restaurant: { id: string; name: string; cuisine: string };
};
/** A dish as the user sees its name, without "(Regular)" and similar. */
export const plainName = (name: string) => name.replace(/\s*\(.*/, "").toLowerCase();

const MAX_LOOKUPS = 6;
const MAX_FRUITLESS = 3;
/** Spice level from which a dish counts as spicy. */
export const SPICY = 3;

/**
 * Remembers the lookups of one user message. It stops a model that keeps searching, and it knows whether a dish is
 * what the user asked for.
 */
export class Lookups {
  readonly dishes = new Map<string, DishFacts>();
  readonly reasons: { reason: string; message: string }[] = [];
  readonly #seen = new Set<string>();
  /** Searches in the user's own words, and whether they found something. */
  readonly #wanted: { words: string[]; found: boolean }[] = [];
  readonly #text: string;
  #count = 0;
  #fruitless = 0;

  constructor(text: string) {
    this.#text = text;
  }

  /** No more lookups for this message. The model must act on what it has, or answer. */
  get closed() {
    return this.#count >= MAX_LOOKUPS || this.#fruitless >= MAX_FRUITLESS;
  }

  /** True for a lookup that would return what the model has already seen. */
  repeats(tool: string, args: Record<string, unknown>): boolean {
    const { limit: _, ...rest } = args;
    const same = (v: unknown): unknown =>
      Array.isArray(v)
        ? [...new Set(v.map(same))].sort()
        : typeof v === "string"
          ? wordsOf(v).sort().join(" ")
          : v;
    const parts = Object.entries(rest)
      .filter(([, v]) => v !== undefined && v !== null && v !== false)
      .map(([k, v]) => [k, same(v)] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    const key = JSON.stringify([tool, parts]);
    if (this.#seen.has(key)) {
      this.#count++;
      this.#fruitless++;
      return true;
    }
    this.#seen.add(key);
    return false;
  }

  sawSearch(result: SearchResult) {
    this.#count++;
    if (!result.total) this.#fruitless++;
    if (result.no_match && !this.reasons.some((r) => r.message === result.no_match!.message)) {
      this.reasons.push(result.no_match);
    }
    // Only the words that the server looked up as a name. "Jain" and "gluten free" became filters.
    const asked = [result.understood?.dish, result.understood?.cuisine]
      .filter((x) => typeof x === "string")
      .flatMap(wordsOf);
    // A word that names nothing, such as "light", is no dish the user could have meant.
    if (asked.length && result.no_match?.reason !== "UNKNOWN_NAME" && containsWords(asked, this.#text)) {
      this.#wanted.push({ words: asked, found: result.total > 0 });
    }
    this.learn(result);
  }
  learn(result: SearchResult) {
    for (const r of result.restaurants) for (const d of r.dishes) this.#add(d, r);
  }
  sawMenu(result: MenuResult) {
    this.#count++;
    this.learnMenu(result);
  }
  learnMenu(result: MenuResult) {
    for (const d of result.dishes) if (d.can_order) this.#add(d, result.restaurant);
  }
  #add(d: SearchResult["restaurants"][number]["dishes"][number], r: DishFacts["restaurant"]) {
    this.dishes.set(d.id, {
      id: d.id,
      name: d.name,
      price: d.price,
      spice: d.spice_level,
      jain: d.jain_friendly && d.veg_type === "veg",
      minutes: d.eta?.minutes ?? null,
      restaurant: { id: r.id, name: r.name, cuisine: r.cuisine },
    });
  }

  /** Why this dish is not what the message asked for, or null. It never replaces the server's own rules. */
  mismatch(dishId: unknown): string | null {
    const dish = this.dishes.get(String(dishId));
    const missing = this.#wanted.some((w) => !w.found);
    const minutes = minutesLimit(this.#text);
    const spicy = wantsSpicy(this.#text);
    const jain = wantsJain(this.#text);
    if (!dish) return missing || spicy || jain || minutes !== null ? "Look this dish up first." : null;
    // "fried rice" is only a part of "egg fried rice", so the most specific searches count.
    const specific = this.#wanted.filter(
      (w) =>
        !this.#wanted.some(
          (o) => o.words.length > w.words.length && w.words.every((x) => o.words.includes(x)),
        ),
    );
    const text = `${dish.name} ${dish.restaurant.name} ${dish.restaurant.cuisine}`;
    if (missing && !specific.some((w) => containsWords(w.words, text))) {
      return `The user asked for "${specific.map((w) => w.words.join(" ")).join(", ")}", and ${dish.name} is something else.`;
    }
    if (jain && !dish.jain) return `The user asked for Jain food, and ${dish.name} is not.`;
    if (spicy && dish.spice < SPICY) return `The user asked for spicy food, and ${dish.name} is not.`;
    if (minutes !== null && dish.minutes !== null && dish.minutes > minutes) {
      return `${dish.name} takes ${dish.minutes} minutes, and the user allows ${minutes}.`;
    }
    return null;
  }

  /** Written by code when the model did not get to an answer. */
  explain(profile: { diet: string; allergens: readonly string[] }): string {
    const fitting = [...this.dishes.values()].filter((d) => !this.mismatch(d.id)).slice(0, 3);
    if (!this.reasons.length && fitting.length) {
      const lines = fitting.map((d) => `- ${d.name} from ${d.restaurant.name}: ₹${d.price}`);
      return ["I found these dishes:", ...lines, "", "Which one would you like? Nothing was ordered."].join(
        "\n",
      );
    }
    // Diet and allergies come first, because no other search can change them.
    const reasons = [...this.reasons]
      .sort((a, b) => Number(b.reason === "BLOCKED") - Number(a.reason === "BLOCKED"))
      .slice(0, 2)
      .map((r) => r.message.replaceAll("the user's", "your"));
    const rules = [
      ...(profile.diet === "nonveg" ? [] : [`your ${profile.diet} diet`]),
      ...(profile.allergens.length ? [`your allergies (${profile.allergens.join(", ")})`] : []),
    ];
    return [
      reasons.length ? "I could not find what you asked for." : "Sorry, I could not finish that.",
      ...reasons,
      ...(rules.length ? [`I always keep to ${rules.join(" and ")}.`] : []),
      "Nothing was ordered. Would you like a different dish, cuisine or limit?",
    ].join(" ");
  }
}
