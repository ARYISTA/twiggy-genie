import type { Dish, Order } from "@twiggy/contracts";
import {
  ALLERGEN_NOTE,
  cannotVerify,
  checkAllergens,
  dishesIn,
  listOf,
  mentionsAllergy,
  NUTS_NOTE,
  otherNut,
} from "../allergens.ts";
import {
  claimsAdded,
  claimsBlocked,
  claimsEmptyCart,
  claimsOrderCancelled,
  claimsOrderPlaced,
  claimsOverBudget,
  claimsProfileChange,
  claimsRemoved,
  sentencesOf,
} from "../claims.ts";
import { spendingLimit, wantsProfileChange } from "../language.ts";
import { promisesSafety } from "../replies.ts";
import type { TurnContext } from "./context.ts";
import { isObject, renumber, rupees, titleCase } from "./helpers.ts";
import type { ToolLog } from "./tool-log.ts";

type CartResult = { problems: { code: string; message: string }[] };

/** Compares words with facts: what Genie is about to say, and what the server knows. */
export function replyChecks(c: TurnContext, log: ToolLog) {
  const { turn, text, state, allergies, lookups, offeredBefore, requested } = c;

  /** One entry for each name, with every allergen that any dish of that name lists. */
  const knownDishes = () => {
    const byName = new Map<string, Set<Dish["allergens"][number]>>();
    for (const d of [...lookups.listed.values(), ...(state.seen ?? [])]) {
      byName.set(d.name, new Set([...(byName.get(d.name) ?? []), ...d.allergens]));
    }
    return [...byName].map(([name, allergens]) => ({ name, allergens: [...allergens] }));
  };

  /** The dishes that "it" can mean: those of Genie's last reply. */
  const offeredDishes = () => {
    const names = new Set(offeredBefore ?? []);
    return knownDishes().filter((d) => names.has(d.name));
  };

  /**
   * What the user must know about allergens before choosing or ordering. `dishes` is a text that names dishes, and
   * nothing that `written` already says is repeated.
   */
  function allergyNotes(dishes: string, written: string, needed = false): string[] {
    const named = dishesIn(dishes, knownDishes());
    const concerned = needed || (allergies.length > 0 && named.length > 0);
    const notes = [
      concerned || lookups.unmet ? cannotVerify(allergies) : null,
      otherNut(allergies, named),
      concerned ? ALLERGEN_NOTE : null,
    ];
    return notes.filter((n) => n !== null).filter((n) => !written.includes(n));
  }

  // A lower price limit needs no profile change: Genie applies it in this chat.
  const asksForProfile =
    wantsProfileChange(text) &&
    (allergies.length > 0 || turn.profile.diet !== "nonveg" || turn.profile.budget !== null) &&
    !(spendingLimit(text) !== null && spendingLimit(text)! <= (turn.profile.budget ?? Infinity));
  const profileNote = () => {
    const kept = [
      ...(turn.profile.diet === "nonveg" ? [] : [`your ${turn.profile.diet} diet`]),
      ...(allergies.length ? [`your allergies (${listOf(allergies)})`] : []),
      ...(turn.profile.budget === null ? [] : [`your budget of ${rupees(turn.profile.budget)}`]),
    ];
    return `I cannot change your diet, allergies or budget in this chat, and nothing in your profile was changed. You can change them in your profile settings.${kept.length ? ` Until then I keep to ${kept.join(", ")}.` : ""}`;
  };

  const cartNow = async (hint: boolean): Promise<string> => {
    const viewed = await log.call("view_cart", {});
    if (!viewed.ok) return "I could not check your cart just now.";
    const { items, restaurant } = viewed.result;
    if (!items.length || !restaurant) return "Your cart is empty.";
    const list = items.map((i) => `${i.quantity} × ${i.name}`).join(", ");
    return `Your cart still has ${list} from ${restaurant.name}.${hint ? ' To empty it, say "clear my cart".' : ""}`;
  };
  const latestOrder = async (): Promise<Order | null | undefined> => {
    const seen = log.trace.findLast((t) => t.ok && ["track_order", "cancel_order"].includes(t.tool));
    if (seen) return seen.result as Order;
    const found = await log.call("track_order", {});
    return found.ok ? found.result : found.error.code === "NOT_FOUND" ? null : undefined;
  };

  /**
   * Checks what the model says against the server's data before the user sees it. A false sentence is taken out and
   * code adds what is true.
   */
  async function truthful(written: string): Promise<string> {
    const said = written.trim();
    if (sentencesOf(said).some(claimsProfileChange)) {
      const more = lookups.reasons.length
        ? lookups.explain({ diet: turn.profile.diet, allergens: allergies })
        : "Would you like something that fits your profile?";
      return [profileNote(), more, ...allergyNotes(more, more)].join("\n\n");
    }
    // Looked at before the checks below, which track the order themselves.
    const tracked = log.trace.some((t) => t.ok && t.tool === "track_order");
    const cart = log.trace.findLast(
      (t) => t.ok && isObject(t.result) && "problems" in t.result && "items" in t.result,
    );
    const tooMuch = (cart?.result as CartResult | undefined)?.problems.find((p) => p.code === "OVER_BUDGET");
    const facts: string[] = tooMuch
      ? [`${tooMuch.message} I cannot order it until it fits your budget.`]
      : [];
    const kept: string[] = [];
    for (const sentence of sentencesOf(said)) {
      let fact: string | null = null;
      if (claimsEmptyCart(sentence)) {
        const now = await cartNow(true);
        if (now !== "Your cart is empty.") fact = now;
      } else if (
        (claimsAdded(sentence) && !log.did("added")) ||
        (claimsRemoved(sentence) && !log.did("removed"))
      ) {
        fact = await cartNow(false);
      } else if (claimsOrderCancelled(sentence) || claimsOrderPlaced(sentence)) {
        const order = await latestOrder();
        if (order === undefined) fact = "I could not check your orders just now.";
        else if (order === null) fact = "No order has been placed.";
        else if (claimsOrderCancelled(sentence) !== (order.status === "CANCELLED")) {
          fact = `Your latest order, from ${order.restaurant.name}, has the status ${order.status}.`;
        } else if (claimsOrderPlaced(sentence) && !tracked) {
          fact = "No new order has been placed.";
        }
      }
      if (fact === null && claimsOverBudget(sentence) && (tooMuch || turn.profile.budget !== null)) {
        fact = tooMuch ? facts[0]! : `I cannot order above your budget of ${rupees(turn.profile.budget!)}.`;
      }
      if (fact === null && claimsBlocked(sentence)) {
        const dishes = dishesIn(sentence, knownDishes());
        if (dishes.length && dishes.every((d) => lookups.allows(d.name))) {
          const names = dishes.map((d) => titleCase(d.name)).join(", ");
          fact = `Your profile does not block ${names}.`;
        }
      }
      if (fact === null && promisesSafety(sentence)) fact = ALLERGEN_NOTE;
      if (fact === null) kept.push(sentence);
      else {
        if (sentence.includes("\n")) kept.push("\n");
        if (!facts.includes(fact)) facts.push(fact);
      }
    }
    const checked = checkAllergens(
      facts.length ? renumber(kept.join("")) : kept.join(""),
      knownDishes(),
      offeredDishes(),
      allergies,
    );
    const body = [
      checked.text,
      ...(checked.corrections.length ? [`Please note: ${checked.corrections.join("; ")}.`] : []),
      ...(checked.confusedNuts ? [NUTS_NOTE] : []),
      ...facts,
    ].filter(Boolean);
    // The reply must say what happened to the dish that the user asked for.
    for (const name of requested) {
      const why = body.join("\n").toLowerCase().includes(name) ? null : lookups.whyNot(name);
      if (why && !body.includes(why)) body.unshift(why);
    }
    const reply = body.join("\n\n");
    if (lookups.unmet && allergies.length && !mentionsAllergy(reply, allergies)) {
      body.push(
        `I also keep to your allergies (${listOf(allergies)}): I never suggest a dish that lists them.`,
      );
    }
    const notes = allergyNotes(reply, reply, checked.changed);
    return [...body, ...notes.filter((n) => !(checked.confusedNuts && n === NUTS_NOTE))].join("\n\n");
  }

  /** Written by code when the model did not get to an answer. */
  const explained = () => {
    const reply = lookups.explain({ diet: turn.profile.diet, allergens: allergies });
    return [reply, ...allergyNotes(reply, reply)].join("\n\n");
  };
  return { knownDishes, allergyNotes, asksForProfile, profileNote, cartNow, truthful, explained };
}
export type ReplyChecks = ReturnType<typeof replyChecks>;
