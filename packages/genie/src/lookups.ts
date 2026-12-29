import type { Dish, MenuResult, Restaurant, SearchResult } from "@twiggy/contracts";
import type { ListedAllergens } from "./allergens.ts";
import {
  containsWords,
  hasSeveralWishes,
  minutesLimit,
  wantsJain,
  wantsSpicy,
  wantsToSwap,
  wordsOf,
} from "./language.ts";

/** What this message's lookups said about a dish. */
export type DishFacts = {
  id: string;
  name: string;
  price: number;
  spice: number;
  jain: boolean;
  allergens: Dish["allergens"];
  minutes: number | null;
  restaurant: { id: string; name: string; cuisine: string };
};
const toFacts = (d: Dish, r: DishFacts["restaurant"]): DishFacts => ({
  id: d.id,
  name: d.name,
  price: d.price,
  spice: d.spice_level,
  jain: d.jain_friendly && d.veg_type === "veg",
  allergens: d.allergens,
  minutes: d.eta?.minutes ?? null,
  restaurant: { id: r.id, name: r.name, cuisine: r.cuisine },
});
/** A dish as the user sees its name, without "(Regular)" and similar. */
export const plainName = (name: string) => name.replace(/\s*\(.*/, "").toLowerCase();

type Wish = { dish: string[]; restaurant: string[]; found: boolean };
const allWords = (w: Wish) => [...w.dish, ...w.restaurant];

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
  readonly #wanted: Wish[] = [];
  /** Seen in another city, so the user can read about them but not order them. */
  readonly #far: { ids: Set<string>; names: Set<string>; city: string; home: string } = {
    ids: new Set(),
    names: new Set(),
    city: "",
    home: "",
  };
  /** The closest dishes to what the user asked for, when that is not available. */
  #alternatives: DishFacts[] = [];
  /** Why dishes cannot be ordered: the first reason for each plain name, in the server's words. */
  readonly #refused = new Map<string, string>();
  /** Allergens of every dish that a lookup showed, also of dishes this user cannot order. */
  readonly listed = new Map<string, ListedAllergens>();
  readonly #text: string;
  #count = 0;
  #fruitless = 0;

  constructor(text: string) {
    this.#text = text;
  }

  /** The user's wish was looked up and nothing that can be ordered was found. */
  get unmet() {
    return this.#wanted.some((w) => !w.found) || (this.reasons.length > 0 && !this.dishes.size);
  }

  /** What the server said about a dish that the user asked for by this name, or null. */
  whyNot(name: string): string | null {
    const own = this.#refused.get(name);
    if (own) return own.replace("the user's", "your");
    const found = this.reasons.find((r) => r.message.toLowerCase().includes(name));
    return found ? found.message.replaceAll("the user's", "your") : null;
  }
  /** Whether the server lets this user order a dish of this name. */
  allows(name: string): boolean {
    return [...this.dishes.values()].some((d) => plainName(d.name) === name);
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
    const { dish, cuisine, restaurant } = result.understood ?? {};
    const wish: Wish = {
      dish: wordsOf(dish ?? cuisine ?? ""),
      restaurant: wordsOf(restaurant ?? ""),
      found: result.restaurants.some((r) => r.delivers_to_you),
    };
    if (allWords(wish).length && containsWords(allWords(wish), this.#text)) {
      this.#wanted.push(wish);
      const others = result.no_match?.alternatives ?? [];
      if (others.length) this.#alternatives = others.map((d) => toFacts(d, d.restaurant));
    }
    this.#list(result.no_match?.alternatives ?? []);
    for (const d of result.no_match?.alternatives ?? []) this.#add(d, d.restaurant);
    this.learn(result);
  }
  #list(dishes: readonly Dish[]) {
    for (const d of dishes) this.listed.set(d.id, { name: plainName(d.name), allergens: d.allergens });
  }
  #refuse(dish: string, message: string) {
    const name = plainName(dish);
    if (!this.#refused.has(name)) this.#refused.set(name, message);
  }
  learn(result: SearchResult) {
    for (const p of result.blocked.problems) this.#refuse(p.dish, p.message);
    for (const r of result.restaurants) {
      this.#list(r.dishes);
      if (r.delivers_to_you) for (const d of r.dishes) this.#add(d, r);
      else this.#addFar(r, r.dishes, result.deliver_to.city);
    }
  }
  sawMenu(result: MenuResult) {
    this.#count++;
    this.learnMenu(result);
  }
  learnMenu(result: MenuResult) {
    this.#list(result.dishes);
    if (!result.restaurant.delivers_to_you) {
      return this.#addFar(result.restaurant, result.dishes, result.deliver_to.city);
    }
    for (const d of result.dishes) {
      if (d.can_order) this.#add(d, result.restaurant);
      else for (const p of d.problems) this.#refuse(d.name, p.message);
    }
  }
  #addFar(r: Restaurant, dishes: readonly Dish[], home: string) {
    this.#far.city = r.city;
    this.#far.home = home;
    this.#far.names.add(r.name.toLowerCase());
    for (const d of dishes) {
      this.#far.ids.add(d.id);
      this.#far.names.add(plainName(d.name));
    }
  }

  /** What code adds to a reply that names something from another city, so it cannot pass for an offer. */
  farNote(reply: string): string | null {
    const said = reply.toLowerCase();
    const here = new Set([...this.dishes.values()].map((d) => plainName(d.name)));
    if (![...this.#far.names].some((n) => said.includes(n) && !here.has(n))) return null;
    return `Restaurants in ${this.#far.city} do not deliver to ${this.#far.home}, so you cannot order these dishes.`;
  }

  #add(d: Dish, r: DishFacts["restaurant"]) {
    this.dishes.set(d.id, toFacts(d, r));
  }

  /** Why this dish is not what the message asked for, or null. It never replaces the server's own rules. */
  mismatch(dishId: unknown): string | null {
    if (this.#far.ids.has(String(dishId))) {
      return `This dish is in ${this.#far.city} and cannot be delivered to ${this.#far.home}.`;
    }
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
          (o) => allWords(o).length > allWords(w).length && allWords(w).every((x) => allWords(o).includes(x)),
        ),
    );
    // A dish must match by its own name or cuisine. The name of its restaurant proves nothing about it.
    const matches = (w: Wish) =>
      containsWords(w.dish, `${dish.name} ${dish.restaurant.cuisine}`) &&
      containsWords(w.restaurant, dish.restaurant.name);
    // When the wish was found, another dish can still be right in a longer message or a swap.
    const oneWish = specific.length > 0 && !hasSeveralWishes(this.#text) && !wantsToSwap(this.#text);
    const saidId = wordsOf(this.#text).includes(dish.id.toLowerCase());
    if ((missing || oneWish) && !saidId && !specific.some(matches)) {
      return `The user asked for "${specific.map((w) => allWords(w).join(" ")).join(", ")}", and ${dish.name} is something else.`;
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
    const why = [
      reasons.length ? "I could not find what you asked for." : "Sorry, I could not finish that.",
      ...reasons,
      ...(rules.length ? [`I always keep to ${rules.join(" and ")}.`] : []),
    ].join(" ");
    const others = this.#alternatives.map((d) => `- ${d.name} from ${d.restaurant.name}: ₹${d.price}`);
    return others.length
      ? [
          why,
          "",
          "The closest dishes you can order:",
          ...others,
          "",
          "Would you like one of these? Nothing was ordered.",
        ].join("\n")
      : `${why} Nothing was ordered. Would you like a different dish, cuisine or limit?`;
  }
}
