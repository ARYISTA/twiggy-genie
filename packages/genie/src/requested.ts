// Which dishes the user named, read from the user's own words and the menu's real dish names. What the model searched
// for does not matter here: it may have looked up only the restaurant.
import { wordsOf } from "./language.ts";

/** Before a dish name, these mean that the user does not ask for that dish. */
const NOT_WANTED =
  /\b(?:no|not|don t want|without|except|besides|but|than|instead of|(?<!\b(?:would|will|d|i|we) )like|similar to|remove|delete|cancel|swap|replace|exchange|switch|change|drop)(?: (?:the|my|a|an|any|one|this|that|from|out|order|for|of)){0,3}$/;
/** "Or something else": the user accepts another dish. */
const FLEXIBLE = /\b(?:or|else|otherwise) (?:something|anything|any|whatever|similar)\b|\bya kuch\b/;

const singular = (word: string) => (word.length > 3 ? word.replace(/s$/, "") : word);
const normal = (text: string) => wordsOf(text).map(singular).join(" ");

/** The dishes that this text asks for. The longest name counts: "Mysore Masala Dosa" is no "Masala Dosa". */
export function requestedDishes(text: string, dishNames: readonly string[]): string[] {
  let rest = ` ${normal(text)} `;
  if (FLEXIBLE.test(rest)) return [];
  const found: string[] = [];
  for (const name of [...dishNames].sort((a, b) => b.length - a.length)) {
    const wanted = ` ${normal(name)} `;
    for (let at = rest.indexOf(wanted); at >= 0; at = rest.indexOf(wanted)) {
      if (!NOT_WANTED.test(rest.slice(0, at)) && !found.includes(name)) found.push(name);
      rest = `${rest.slice(0, at)} | ${rest.slice(at + wanted.length)}`;
    }
  }
  return found;
}

/** `plainName` is the dish's name without its size. "Masala Dosa" and "Mysore Masala Dosa" are different dishes. */
export const isRequested = (plainName: string, requested: readonly string[]): boolean =>
  requested.some((name) => normal(name) === normal(plainName));
