import { namedRestaurant, wantsToOrder } from "../language.ts";
import type { Parts } from "./endings.ts";
import { limited } from "./limits.ts";
import type { TurnResult } from "./types.ts";

export type NamedRestaurant = {
  /** The only restaurant whose dishes may be added in this message. */
  onlyFrom: { id: string; name: string } | null;
  itsDishes: ReadonlySet<string>;
  /** For the model. */
  notes: string[];
};

/**
 * A restaurant that the user names is looked up by code, so that no other one can quietly take its place. The turn ends
 * here when nothing can be ordered from it.
 */
export async function findNamedRestaurant({ c, log, end }: Parts): Promise<NamedRestaurant | TurnResult> {
  const { turn, text, lookups } = c;
  const { finish } = end;
  const notes: string[] = [];
  let onlyFrom = null as NamedRestaurant["onlyFrom"];
  let itsDishes = new Set<string>();
  const named = namedRestaurant(text);
  if (named && "id" in named) {
    const menu = await log.call("get_menu", { restaurant_id: named.id });
    if (menu.ok) {
      const { restaurant, deliver_to } = menu.result;
      if (wantsToOrder(text) && !restaurant.delivers_to_you) {
        return finish(
          "replied",
          `${restaurant.name} (${restaurant.id}) is in ${restaurant.city} and does not deliver to ${deliver_to.city}. I did not add anything. Would you like something similar in ${deliver_to.city}?`,
        );
      }
      if (wantsToOrder(text) && !restaurant.accepts_orders) {
        return finish(
          "replied",
          `${restaurant.name} (${restaurant.id}) is closed and not taking orders now. I did not add anything. Would you like something from another restaurant?`,
        );
      }
      if (restaurant.delivers_to_you) onlyFrom = restaurant;
      else
        notes.push(`${restaurant.name} is in ${restaurant.city} and does not deliver to ${deliver_to.city}.`);
      itsDishes = new Set(menu.result.dishes.map((d) => d.id));
      lookups.learnMenu(menu.result);
    } else if (menu.error.code === "NOT_FOUND") {
      return finish(
        "replied",
        `There is no restaurant ${named.id}. Would you like me to look for a dish or cuisine?`,
      );
    }
  } else if (named) {
    const search = await log.call(
      "search_restaurants",
      limited(c, "search_restaurants", { query: named.name }),
    );
    if (search.ok) {
      const result = search.result;
      onlyFrom = result.restaurants.find((r) => r.name.toLowerCase() === named.name.toLowerCase()) ?? null;
      if (!onlyFrom && named.certain && result.no_match?.reason === "UNKNOWN_NAME") {
        return finish(
          "replied",
          `There is no restaurant named "${named.name}" on Twiggy, so I did not add anything. Would you like me to look for a dish or cuisine instead?`,
        );
      }
      if (!onlyFrom && result.no_match) notes.push(`About ${named.name}: ${result.no_match.message}`);
      lookups.learn(result);
      // The search shows a few dishes only. The whole menu is needed to tell its dishes from others.
      const menu = onlyFrom && (await turn.tools.call("get_menu", { restaurant_id: onlyFrom.id }));
      if (menu?.ok) {
        itsDishes = new Set(menu.result.dishes.map((d) => d.id));
        lookups.learnMenu(menu.result);
      }
    }
  }
  if (onlyFrom) {
    notes.push(
      `The user named the restaurant ${onlyFrom.name} (${onlyFrom.id}). Only dishes from it can be added in this message.`,
    );
  }
  return { onlyFrom, itsDishes, notes };
}
