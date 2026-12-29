import { isConsent, lineToSwap, statesQuantity, wantsToRemove, wantsToSwap, wordsOf } from "../language.ts";
import { plainName } from "../lookups.ts";
import { isRequested, requestedDishes } from "../requested.ts";
import type { ToolOutcome } from "../tools.ts";
import type { TurnContext } from "./context.ts";
import { type Args, titleCase, without } from "./helpers.ts";
import type { NamedRestaurant } from "./named-restaurant.ts";
import type { ToolLog } from "./tool-log.ts";

type Reject = (message: string) => ToolOutcome;

/** Carries out the model's changes to the cart, as far as they are what the user asked for. */
export function cartEditor(c: TurnContext, log: ToolLog, { onlyFrom, itsDishes }: NamedRestaurant) {
  const { turn, text, state, lookups, requested, allNames, offeredBefore, picking, recentlyAsked } = c;

  /**
   * The last dish leaves the cart only when a new dish is in it, or when the turn ends. Otherwise a model could empty
   * the cart and fill it from another restaurant without asking the user.
   */
  let leaving = null as Args | null;
  /** The arguments of the last `add_to_cart`, which a yes to a cart replacement repeats. */
  let sentToCart: Args = {};
  /** The cart was changed by a swap and the user has not seen it yet. */
  let swapped = false;
  const added = new Set<string>();
  let addedBeforeSwitch = new Set<string>();

  function wrongDish(dishId: unknown): string | null {
    const dish = lookups.dishes.get(String(dishId));
    if (onlyFrom && itsDishes.size && !itsDishes.has(String(dishId))) {
      return `The user asked for ${onlyFrom.name}, and ${dish?.name ?? "this dish"} is from another restaurant.`;
    }
    // Also for an id that no lookup in this message showed.
    const plain = turn.dishNames?.get(String(dishId));
    if (plain && !wordsOf(text).includes(String(dishId).toLowerCase())) {
      if (requested.length && !isRequested(plain, requested)) {
        return `The user asked for ${requested.map(titleCase).join(", ")}, and ${titleCase(plain)} is a different dish.`;
      }
      // "Yes" may accept an offer. Without one, the request before it still counts.
      const before = isConsent(turn.text) ? requestedDishes(recentlyAsked.at(-1)!, allNames) : [];
      if (before.length && !isRequested(plain, before) && !offeredBefore?.includes(plain)) {
        return `The user asked for ${before.map(titleCase).join(", ")}, and ${titleCase(plain)} is a different dish.`;
      }
    }
    if (picking && offeredBefore?.length && dish && !offeredBefore.includes(plainName(dish.name))) {
      return `${dish.name} was not in your last offer.`;
    }
    return lookups.mismatch(dishId);
  }

  /**
   * Turns an added dish into one atomic swap when the user asked for one, also when the model forgot the old dish or
   * removed it separately. Returns the new arguments, null when this is no swap, or what the model must do first.
   */
  async function swapFor(args: Args): Promise<Args | string | null> {
    const wished = recentlyAsked.some(wantsToSwap);
    const given = args.replaces_dish_id ?? leaving?.dish_id;
    if (given === undefined && (!wished || swapped)) return null;
    const viewed = await turn.tools.call("view_cart", {});
    if (!viewed.ok) return "The cart could not be read. Try again.";
    const cart = viewed.result;
    if (!cart.items.length || !cart.restaurant || cart.cart_id === null)
      return without(args, ["replaces_dish_id"]);
    if (args.replaces_dish_id !== undefined && !wished && !recentlyAsked.some(wantsToRemove)) {
      return "The user did not ask to replace a dish. Leave out replaces_dish_id.";
    }
    const old =
      given === undefined
        ? lineToSwap(text, cart.items, String(args.dish_id))
        : cart.items.find((i) => i.dish_id === given);
    if (!old) {
      // A new quantity of a dish that is already there, such as "change it to two", is no swap.
      if (cart.items.some((i) => i.dish_id === args.dish_id)) return null;
      return `It is not clear which dish to replace. Set replaces_dish_id to one of these, or ask the user: ${cart.items.map((i) => `${i.dish_id} ${i.name}`).join(", ")}.`;
    }
    if (old.dish_id === args.dish_id) return null;
    const { quantity, mode: _, ...rest } = args;
    return {
      ...rest,
      replaces_dish_id: old.dish_id,
      // Without a number from the user, the server keeps the old dish's quantity.
      ...(statesQuantity(text) && quantity !== undefined && { quantity }),
      ...(state.spendingLimit !== null && { max_total: state.spendingLimit }),
      expected_cart: { cart_id: cart.cart_id, version: cart.version },
    };
  }

  async function removeDish(args: Args, reject: Reject) {
    const viewed = await turn.tools.call("view_cart", {});
    if (!viewed.ok) return reject("The cart could not be read. Try again.");
    const cart = viewed.result;
    if (cart.cart_id === null || !cart.restaurant || !cart.items.some((i) => i.dish_id === args.dish_id)) {
      return reject("This dish is not in the cart.");
    }
    // In a swap, no dish leaves before the new one is in.
    if (cart.items.length === 1 || recentlyAsked.some(wantsToSwap)) {
      if (!recentlyAsked.some((said) => wantsToRemove(said) || wantsToSwap(said))) {
        return reject("The user did not ask to remove their last dish. Ask them first.");
      }
      leaving = args;
      const note = "It stays in the cart until another dish takes its place, or until you reply.";
      const outcome = { ok: true as const, result: { will_be_removed: args.dish_id, note }, ms: 0 };
      log.record("add_to_cart", args, outcome);
      return outcome;
    }
    // If the cart changes now, this dish may have become the last one. The server then refuses.
    const { cart_id, version, restaurant } = cart;
    return log.call("add_to_cart", {
      ...args,
      expected_cart: { cart_id, version, restaurant_id: restaurant.id },
    });
  }

  /** One `add_to_cart` of the model, with the user's limits already in its arguments. */
  async function change(args: Args, reject: Reject): Promise<ToolOutcome> {
    if (args.quantity === 0 && args.mode === "set") return removeDish(args, reject);
    if (leaving?.dish_id === args.dish_id) leaving = null;
    const unwanted = wrongDish(args.dish_id);
    if (unwanted) return reject(`${unwanted} Tell the user, and let them choose.`);
    const swap = await swapFor(args);
    if (typeof swap === "string") return reject(swap);
    if (swap) {
      sentToCart = swap;
      const outcome = await log.call("add_to_cart", swap);
      if (outcome.ok) {
        leaving = null;
        swapped = true;
      }
      return outcome;
    }
    sentToCart = args;
    const added = await log.call("add_to_cart", args);
    const old = leaving;
    // An add of quantity 0 succeeds without adding anything, so the cart itself is checked.
    if (added.ok && old && added.result.items.some((i) => i.dish_id !== old.dish_id)) {
      leaving = null;
      return log.call("add_to_cart", old);
    }
    return added;
  }

  return {
    change,
    /**
     * A model that takes over in the middle of a message sees what was done, but may still begin again. Adding the same
     * dish twice would then double it.
     */
    doneBeforeSwitch: (args: Args) => args.mode !== "set" && addedBeforeSwitch.has(String(args.dish_id)),
    wasAdded: (dishId: unknown) => void added.add(String(dishId)),
    modelSwitched: () => void (addedBeforeSwitch = new Set(added)),
    get leaving() {
      return leaving;
    },
    get sentToCart() {
      return sentToCart;
    },
    get swapped() {
      return swapped;
    },
  };
}
export type CartEditor = ReturnType<typeof cartEditor>;
